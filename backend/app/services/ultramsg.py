import hashlib
import hmac
import time
from decimal import Decimal
from typing import Optional
import httpx
from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Customer, MessageLog, NotificationSetting, Transaction, now_karachi
from .ledger import compute_customer_totals, log_audit, normalize_pakistani_phone


def _fmt_rs(val: Decimal | float) -> str:
    d = Decimal(str(val))
    if d == d.to_integral_value():
        return f"{int(d):,}"
    return f"{float(d):,.2f}"


def _first_name(full_name: str) -> str:
    return (full_name or "Customer").strip().split()[0]


def build_message_text(
    message_type: str,
    customer: Customer,
    balance: Decimal,
    tx_amount: Optional[Decimal] = None,
) -> str:
    name = _first_name(customer.full_name)
    bal_str = _fmt_rs(balance)
    amt_str = _fmt_rs(tx_amount) if tx_amount is not None else "0"

    if message_type == "new_credit":
        return (
            f"Assalam-o-Alaikum {name}!\n\n"
            f"Aap ke AL JANNAT Store account mein Rs. {amt_str} ka naya udhaar add hua hai.\n\n"
            f"Total outstanding balance: Rs. {bal_str}.\n\n"
            "Thank you!\nAL JANNAT Store"
        )
    if message_type == "final_payment" or (message_type == "payment_confirmation" and balance <= Decimal("0.00")):
        return (
            f"Assalam-o-Alaikum {name}!\n\n"
            f"Aap ki Rs. {amt_str} payment receive ho gayi hai.\n\n"
            f"Remaining balance: Rs. {bal_str}. Aap ka hisaab clear ho gaya hai!\n\n"
            "Thank you!\nAL JANNAT Store"
        )
    if message_type == "payment_confirmation":
        return (
            f"Assalam-o-Alaikum {name}!\n\n"
            f"Aap ki Rs. {amt_str} payment receive ho gayi hai.\n\n"
            f"Remaining balance: Rs. {bal_str}.\n\n"
            "Thank you!\nAL JANNAT Store"
        )
    # monthly_reminder, daily_reminder, manual_reminder
    return (
        f"Assalam-o-Alaikum {name}!\n\n"
        f"AL JANNAT Store par aap ka outstanding balance Rs. {bal_str} hai.\n\n"
        "Meherbani farma kar apna udhaar clear kar dein.\n\n"
        "Thank you!"
    )


def get_or_create_settings(db: Session) -> NotificationSetting:
    setting = db.get(NotificationSetting, 1)
    if not setting:
        setting = NotificationSetting(id=1)
        db.add(setting)
        db.commit()
        db.refresh(setting)
    return setting


def get_ultramsg_instance_base_url() -> str:
    settings = get_settings()
    base = settings.ULTRAMSG_BASE_URL.strip().rstrip("/")
    inst = settings.ULTRAMSG_INSTANCE_ID.strip().strip("/")
    if not inst:
        return base
    if base.endswith(f"/{inst}"):
        return base
    return f"{base}/{inst}"


def get_instance_status() -> dict:
    settings = get_settings()
    if not settings.ultramsg_configured:
        return {"configured": False, "account_status": "not_configured", "detail": "Set ULTRAMSG_INSTANCE_ID and ULTRAMSG_TOKEN in .env."}
    url = f"{get_ultramsg_instance_base_url()}/instance/status"
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(url, params={"token": settings.ULTRAMSG_TOKEN.strip()})
        if resp.status_code >= 400:
            return {"configured": True, "account_status": "error", "detail": f"HTTP {resp.status_code}"}
        data = resp.json()
        acct = data.get("status", {}).get("accountStatus", {})
        return {
            "configured": True,
            "account_status": acct.get("status", "unknown"),
            "substatus": acct.get("substatus", ""),
        }
    except Exception as exc:
        return {"configured": True, "account_status": "unreachable", "detail": str(exc)[:180]}


def send_via_ultramsg(
    db: Session,
    customer: Customer,
    message_type: str,
    message_body: str,
    transaction_id: Optional[int] = None,
    dedup_key: Optional[str] = None,
    existing_log: Optional[MessageLog] = None,
) -> MessageLog:
    """
    Send WhatsApp text via official UltraMsg API:
      POST {ULTRAMSG_BASE_URL}/{ULTRAMSG_INSTANCE_ID}/messages/chat
    Honestly marks API acceptance as 'submitted' (never falsely 'delivered').
    """
    settings = get_settings()
    phone = normalize_pakistani_phone(customer.whatsapp_number or customer.phone_number)
    # UltraMsg expects international number (e.g., +923001234567)
    if dedup_key and existing_log is None:
        already = (
            db.query(MessageLog)
            .filter(
                MessageLog.dedup_key == dedup_key,
                MessageLog.status.in_(["queued", "submitted", "delivered", "read"]),
            )
            .first()
        )
        if already:
            return already

    if existing_log is not None:
        log = existing_log
        log.status = "queued"
        log.error_message = None
        log.retry_count += 1
        log.updated_at = now_karachi()
    else:
        log = MessageLog(
            customer_id=customer.id,
            transaction_id=transaction_id,
            channel="ultramsg",
            message_type=message_type,
            recipient_phone=phone,
            message_body=message_body,
            status="queued",
            dedup_key=dedup_key,
            created_at=now_karachi(),
            updated_at=now_karachi(),
        )
        db.add(log)
    db.commit()
    db.refresh(log)

    if not settings.ultramsg_configured:
        log.status = "failed"
        log.error_message = (
            "UltraMsg credentials (ULTRAMSG_INSTANCE_ID / ULTRAMSG_TOKEN) are not configured in .env."
        )
        log.updated_at = now_karachi()
        db.commit()
        db.refresh(log)
        return log

    url = f"{get_ultramsg_instance_base_url()}/messages/chat"
    payload = {
        "token": settings.ULTRAMSG_TOKEN.strip(),
        "to": phone,
        "body": message_body,
    }

    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(url, data=payload)
        if resp.status_code >= 400:
            log.status = "failed"
            log.error_message = f"UltraMsg HTTP {resp.status_code}: {resp.text[:300]}"
        else:
            data = {}
            try:
                data = resp.json()
            except Exception:
                data = {}
            sent_flag = str(data.get("sent", "")).lower()
            msg_id = data.get("id")
            if sent_flag == "true" or msg_id:
                # Honest status: submitted to provider, NOT confirmed delivered yet
                log.status = "submitted"
                log.provider_message_id = str(msg_id) if msg_id is not None else None
            elif data.get("error"):
                log.status = "failed"
                log.error_message = str(data.get("error"))[:300]
            else:
                log.status = "unknown"
                log.error_message = f"Unrecognized provider response: {resp.text[:200]}"
    except httpx.TimeoutException:
        log.status = "failed"
        log.error_message = "UltraMsg request timed out after 15s."
    except Exception as exc:
        log.status = "failed"
        log.error_message = f"UltraMsg error: {str(exc)[:250]}"

    log.updated_at = now_karachi()
    db.commit()
    db.refresh(log)
    return log


def trigger_transaction_whatsapp(db: Session, tx: Transaction) -> Optional[MessageLog]:
    customer = db.get(Customer, tx.customer_id)
    if not customer or not customer.whatsapp_consent:
        return None
    totals = compute_customer_totals(db, customer.id)
    balance = totals["current_balance"]
    amt = Decimal(str(tx.amount))

    if tx.tx_type == "credit":
        msg_type = "new_credit"
    elif tx.tx_type == "payment":
        msg_type = "final_payment" if balance <= Decimal("0.00") else "payment_confirmation"
    else:
        return None

    body = build_message_text(msg_type, customer, balance, tx_amount=amt)
    return send_via_ultramsg(
        db=db,
        customer=customer,
        message_type=msg_type,
        message_body=body,
        transaction_id=tx.id,
        dedup_key=f"tx:{tx.id}:{msg_type}",
    )


def send_customer_reminder(
    db: Session,
    customer_id: int,
    message_type: str = "manual_reminder",
    is_automated: bool = False,
) -> MessageLog:
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")
    if not customer.whatsapp_consent:
        raise HTTPException(
            status_code=400,
            detail=f"{customer.full_name} has not opted in for WhatsApp notifications.",
        )
    if is_automated and not customer.reminder_enabled:
        raise HTTPException(
            status_code=400,
            detail=f"Reminders are disabled for {customer.full_name}.",
        )

    totals = compute_customer_totals(db, customer.id)
    balance = totals["current_balance"]
    if balance <= Decimal("0.00"):
        raise HTTPException(status_code=400, detail=f"{customer.full_name} has Rs. 0 outstanding balance.")

    now_dt = now_karachi()
    dedup_key = None
    if message_type == "monthly_reminder":
        dedup_key = f"monthly:{customer.id}:{now_dt.strftime('%Y-%m')}"
    elif message_type == "daily_reminder":
        dedup_key = f"daily:{customer.id}:{now_dt.strftime('%Y-%m-%d')}"

    body = build_message_text(message_type, customer, balance)
    log = send_via_ultramsg(
        db=db,
        customer=customer,
        message_type=message_type,
        message_body=body,
        dedup_key=dedup_key,
    )
    log_audit(
        db,
        entity_type="message_log",
        entity_id=log.id,
        action=f"whatsapp_{message_type}",
        details={"customer_id": customer.id, "status": log.status},
    )
    db.commit()
    return log


def send_bulk_reminders(
    db: Session,
    message_type: str = "manual_reminder",
    is_automated: bool = False,
) -> dict:
    setting = get_or_create_settings(db)
    if is_automated and setting.pause_all_automated:
        return {"sent": 0, "skipped": 0, "failed": 0, "paused": True, "logs": []}

    customers = (
        db.query(Customer)
        .filter(Customer.whatsapp_consent.is_(True), Customer.reminder_enabled.is_(True))
        .all()
    )
    delay = max(0.2, min(float(setting.rate_limit_seconds or 1.5), 5.0))

    sent_count = 0
    failed_count = 0
    skipped_count = 0
    results = []

    for idx, cust in enumerate(customers):
        totals = compute_customer_totals(db, cust.id)
        if totals["current_balance"] <= Decimal("0.00"):
            skipped_count += 1
            continue
        if idx > 0:
            time.sleep(delay)
        try:
            log = send_customer_reminder(db, cust.id, message_type=message_type, is_automated=is_automated)
            results.append(log.id)
            if log.status in ("submitted", "delivered", "read"):
                sent_count += 1
            else:
                failed_count += 1
        except HTTPException:
            skipped_count += 1

    return {
        "sent": sent_count,
        "failed": failed_count,
        "skipped": skipped_count,
        "paused": False,
        "log_ids": results,
    }


def retry_failed_messages(db: Session, log_id: Optional[int] = None) -> dict:
    setting = get_or_create_settings(db)
    delay = max(0.2, min(float(setting.rate_limit_seconds or 1.5), 5.0))
    query = db.query(MessageLog).filter(MessageLog.status == "failed")
    if log_id is not None:
        query = query.filter(MessageLog.id == log_id)
    failed_logs = query.order_by(MessageLog.id.asc()).all()

    retried = 0
    succeeded = 0
    for idx, log in enumerate(failed_logs):
        cust = db.get(Customer, log.customer_id)
        if not cust:
            continue
        if idx > 0:
            time.sleep(delay)
        updated = send_via_ultramsg(
            db=db,
            customer=cust,
            message_type=log.message_type,
            message_body=log.message_body,
            transaction_id=log.transaction_id,
            existing_log=log,
        )
        retried += 1
        if updated.status in ("submitted", "delivered", "read"):
            succeeded += 1

    return {"retried": retried, "succeeded": succeeded}


def verify_webhook_secret(provided_secret: Optional[str], raw_body: bytes = b"", signature: Optional[str] = None) -> bool:
    secret = get_settings().ULTRAMSG_WEBHOOK_SECRET.strip()
    if not secret:
        return True
    if provided_secret and hmac.compare_digest(provided_secret.strip(), secret):
        return True
    if signature and raw_body:
        digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        if hmac.compare_digest(signature.strip(), digest):
            return True
    return False


def process_ultramsg_webhook(db: Session, payload: dict) -> Optional[MessageLog]:
    """Process UltraMsg message_ack / status webhook callback."""
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    msg_id = str(data.get("id") or payload.get("id") or "").strip()
    if not msg_id:
        return None

    log = db.query(MessageLog).filter(MessageLog.provider_message_id == msg_id).first()
    if not log:
        return None

    event_name = str(payload.get("event_name") or "").lower()
    ack = str(data.get("ack") or "").lower()
    status_str = str(data.get("status") or "").lower()

    if ack in ("3", "read", "played") or "read" in status_str:
        log.status = "read"
    elif ack in ("2", "device", "delivered") or "delivered" in status_str:
        log.status = "delivered"
    elif ack in ("1", "server", "sent") or "sent" in status_str:
        log.status = "submitted"
    elif "fail" in event_name or "error" in status_str or ack == "-1":
        log.status = "failed"
    log.updated_at = now_karachi()
    db.commit()
    db.refresh(log)
    return log
