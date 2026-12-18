import json
import random
import re
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy import and_, desc
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import (
    AuditLog,
    Customer,
    NotificationSetting,
    Payment,
    Transaction,
    now_karachi,
)
from ..schemas import CustomerCreate, CustomerOut, CustomerUpdate, TransactionCreate, TransactionOut


def normalize_pakistani_phone(raw_phone: str) -> str:
    """Normalize Pakistani / international phone numbers to E.164 (+923XXXXXXXXX)."""
    cleaned = re.sub(r"[^\d+]", "", (raw_phone or "").strip())
    if not cleaned:
        raise HTTPException(status_code=400, detail="Phone number is required.")
    if cleaned.startswith("00"):
        cleaned = "+" + cleaned[2:]
    if cleaned.startswith("03") and len(cleaned) == 11:
        return "+92" + cleaned[1:]
    if cleaned.startswith("3") and len(cleaned) == 10:
        return "+92" + cleaned
    if cleaned.startswith("92") and len(cleaned) >= 11:
        return "+" + cleaned
    if cleaned.startswith("+") and 9 <= len(cleaned) <= 16:
        return cleaned
    if len(cleaned) >= 10 and cleaned.isdigit():
        return "+" + cleaned
    raise HTTPException(status_code=400, detail=f"Invalid phone number format: {raw_phone}")


def log_audit(
    db: Session,
    entity_type: str,
    entity_id: Optional[int],
    action: str,
    details: dict,
    actor: str = "shopkeeper",
) -> None:
    entry = AuditLog(
        entity_type=entity_type,
        entity_id=entity_id,
        action=action,
        actor=actor,
        details_json=json.dumps(details, default=str),
        created_at=now_karachi(),
    )
    db.add(entry)


def compute_customer_totals(db: Session, customer_id: int) -> dict[str, Decimal]:
    """
    Deterministic balance engine.
    Formula:
      Outstanding Balance = Total Confirmed Credit - Total Confirmed Payments + Applicable Adjustments
    Confirmed reversals offset the exact transaction type they reference.
    Pending and rejected transactions NEVER affect financial totals.
    """
    txs = (
        db.query(Transaction)
        .filter(
            Transaction.customer_id == customer_id,
            Transaction.confirmation_status == "confirmed",
        )
        .all()
    )
    tx_by_id = {tx.id: tx for tx in txs}

    total_credit = Decimal("0.00")
    total_payments = Decimal("0.00")
    total_adjustments = Decimal("0.00")

    for tx in txs:
        amt = Decimal(str(tx.amount))
        if tx.tx_type == "credit":
            total_credit += amt
        elif tx.tx_type == "payment":
            total_payments += amt
        elif tx.tx_type == "adjustment":
            total_adjustments += amt
        elif tx.tx_type == "reversal" and tx.reference_tx_id:
            ref = tx_by_id.get(tx.reference_tx_id)
            if ref is None:
                ref = db.get(Transaction, tx.reference_tx_id)
            if ref is not None:
                if ref.tx_type == "credit":
                    total_credit -= amt
                elif ref.tx_type == "payment":
                    total_payments -= amt
                elif ref.tx_type == "adjustment":
                    total_adjustments -= Decimal(str(ref.amount))

    outstanding = total_credit - total_payments + total_adjustments
    return {
        "total_credit": total_credit.quantize(Decimal("0.01")),
        "total_payments": total_payments.quantize(Decimal("0.01")),
        "total_adjustments": total_adjustments.quantize(Decimal("0.01")),
        "current_balance": outstanding.quantize(Decimal("0.01")),
    }


def serialize_customer(db: Session, customer: Customer) -> CustomerOut:
    totals = compute_customer_totals(db, customer.id)
    limit_val = Decimal(str(customer.credit_limit))
    bal_val = totals["current_balance"]
    utilization = float((bal_val / limit_val) * Decimal("100")) if limit_val > 0 else 0.0
    return CustomerOut(
        id=customer.id,
        full_name=customer.full_name,
        phone_number=customer.phone_number,
        whatsapp_number=customer.whatsapp_number,
        address=customer.address,
        credit_limit=float(limit_val),
        current_balance=float(bal_val),
        total_credit=float(totals["total_credit"]),
        total_payments=float(totals["total_payments"]),
        total_adjustments=float(totals["total_adjustments"]),
        utilization_pct=round(utilization, 1),
        near_limit=utilization >= 80.0 and bal_val > 0,
        over_limit=bal_val > limit_val,
        whatsapp_consent=customer.whatsapp_consent,
        reminder_enabled=customer.reminder_enabled,
        is_demo=customer.is_demo,
        created_at=customer.created_at,
    )


def serialize_transaction(db: Session, tx: Transaction) -> TransactionOut:
    reversed_by = (
        db.query(Transaction.id)
        .filter(
            Transaction.reference_tx_id == tx.id,
            Transaction.tx_type == "reversal",
            Transaction.confirmation_status == "confirmed",
        )
        .first()
    )
    customer_name = tx.customer.full_name if tx.customer else f"Customer #{tx.customer_id}"
    return TransactionOut(
        id=tx.id,
        customer_id=tx.customer_id,
        customer_name=customer_name,
        tx_type=tx.tx_type,
        amount=float(tx.amount),
        description=tx.description,
        tx_date=tx.tx_date,
        tx_time=tx.tx_time,
        created_at=tx.created_at,
        entry_source=tx.entry_source,
        confirmation_status=tx.confirmation_status,
        reference_tx_id=tx.reference_tx_id,
        is_demo=tx.is_demo,
        reversed_by_tx_id=reversed_by[0] if reversed_by else None,
    )


def create_customer(db: Session, payload: CustomerCreate) -> Customer:
    norm_phone = normalize_pakistani_phone(payload.phone_number)
    norm_wa = normalize_pakistani_phone(payload.whatsapp_number or payload.phone_number)

    existing = db.query(Customer).filter(Customer.phone_number == norm_phone).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A customer with phone {norm_phone} already exists ({existing.full_name}).",
        )

    customer = Customer(
        full_name=payload.full_name,
        phone_number=norm_phone,
        whatsapp_number=norm_wa,
        address=payload.address,
        credit_limit=payload.credit_limit,
        whatsapp_consent=payload.whatsapp_consent,
        reminder_enabled=payload.reminder_enabled,
        is_demo=payload.is_demo,
        created_at=now_karachi(),
        updated_at=now_karachi(),
    )
    db.add(customer)
    db.flush()
    log_audit(
        db,
        entity_type="customer",
        entity_id=customer.id,
        action="customer_created",
        details={"full_name": customer.full_name, "credit_limit": str(customer.credit_limit)},
    )
    db.commit()
    db.refresh(customer)
    return customer


def update_customer(db: Session, customer_id: int, payload: CustomerUpdate) -> Customer:
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")

    changes = {}
    data = payload.model_dump(exclude_unset=True)
    if "phone_number" in data and data["phone_number"] is not None:
        data["phone_number"] = normalize_pakistani_phone(data["phone_number"])
        conflict = (
            db.query(Customer)
            .filter(Customer.phone_number == data["phone_number"], Customer.id != customer_id)
            .first()
        )
        if conflict:
            raise HTTPException(status_code=409, detail="Phone number already assigned to another customer.")
    if "whatsapp_number" in data and data["whatsapp_number"] is not None:
        data["whatsapp_number"] = normalize_pakistani_phone(data["whatsapp_number"])

    for field, value in data.items():
        old_val = getattr(customer, field)
        if old_val != value:
            changes[field] = {"old": str(old_val), "new": str(value)}
            setattr(customer, field, value)

    if changes:
        customer.updated_at = now_karachi()
        log_audit(db, "customer", customer.id, "customer_updated", changes)
        db.commit()
        db.refresh(customer)
    return customer


def record_transaction(db: Session, payload: TransactionCreate) -> Transaction:
    customer = db.get(Customer, payload.customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")

    # Never allow AI-extracted entries to silently confirm without explicit approval
    if payload.entry_source in ("voice", "image", "text") and payload.confirmation_status not in ("pending", "confirmed"):
        raise HTTPException(status_code=400, detail="Invalid confirmation status.")

    if payload.idempotency_key:
        existing_key = (
            db.query(Transaction)
            .filter(Transaction.idempotency_key == payload.idempotency_key)
            .first()
        )
        if existing_key:
            return existing_key

    now_dt = now_karachi()
    tx_date = payload.tx_date or now_dt.date()
    tx_time = payload.tx_time or now_dt.strftime("%H:%M:%S")

    # Duplicate guard within 15 seconds for identical confirmed entries
    if not payload.allow_duplicate and payload.confirmation_status == "confirmed":
        cutoff = now_dt - timedelta(seconds=15)
        recent_dup = (
            db.query(Transaction)
            .filter(
                and_(
                    Transaction.customer_id == payload.customer_id,
                    Transaction.tx_type == payload.tx_type,
                    Transaction.amount == payload.amount,
                    Transaction.description == payload.description.strip(),
                    Transaction.confirmation_status == "confirmed",
                    Transaction.created_at >= cutoff,
                )
            )
            .first()
        )
        if recent_dup:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Duplicate transaction detected within 15 seconds. Confirm allow_duplicate if intentional.",
            )

    if payload.tx_type == "reversal":
        if not payload.reference_tx_id:
            raise HTTPException(status_code=400, detail="Reversal requires reference_tx_id.")
        ref_tx = db.get(Transaction, payload.reference_tx_id)
        if not ref_tx or ref_tx.customer_id != payload.customer_id:
            raise HTTPException(status_code=404, detail="Referenced transaction not found for customer.")
        if ref_tx.tx_type == "reversal":
            raise HTTPException(status_code=400, detail="Cannot reverse a reversal transaction.")
        if ref_tx.confirmation_status != "confirmed":
            raise HTTPException(status_code=400, detail="Only confirmed transactions can be reversed.")
        already_reversed = (
            db.query(Transaction)
            .filter(
                Transaction.reference_tx_id == ref_tx.id,
                Transaction.tx_type == "reversal",
                Transaction.confirmation_status == "confirmed",
            )
            .first()
        )
        if already_reversed:
            raise HTTPException(status_code=409, detail="This transaction has already been reversed.")

    tx = Transaction(
        customer_id=payload.customer_id,
        tx_type=payload.tx_type,
        amount=payload.amount,
        description=payload.description.strip() or f"{payload.tx_type.title()} entry",
        tx_date=tx_date,
        tx_time=tx_time,
        created_at=now_dt,
        entry_source=payload.entry_source,
        confirmation_status=payload.confirmation_status,
        reference_tx_id=payload.reference_tx_id,
        idempotency_key=payload.idempotency_key,
        is_demo=payload.is_demo,
    )
    db.add(tx)
    db.flush()

    if tx.tx_type == "payment" and tx.confirmation_status == "confirmed":
        payment = Payment(
            customer_id=tx.customer_id,
            transaction_id=tx.id,
            amount=tx.amount,
            payment_method=payload.payment_method or "cash",
            notes=tx.description,
            is_demo=tx.is_demo,
            created_at=now_dt,
        )
        db.add(payment)

    log_audit(
        db,
        entity_type="transaction",
        entity_id=tx.id,
        action=f"transaction_{tx.confirmation_status}",
        details={
            "customer_id": tx.customer_id,
            "tx_type": tx.tx_type,
            "amount": str(tx.amount),
            "entry_source": tx.entry_source,
        },
    )
    db.commit()
    db.refresh(tx)
    return tx


def confirm_pending_transaction(db: Session, tx_id: int, payment_method: str = "cash") -> Transaction:
    tx = db.get(Transaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    if tx.confirmation_status != "pending":
        raise HTTPException(status_code=400, detail=f"Transaction is already {tx.confirmation_status}.")

    tx.confirmation_status = "confirmed"
    if tx.tx_type == "payment":
        existing_pay = db.query(Payment).filter(Payment.transaction_id == tx.id).first()
        if not existing_pay:
            db.add(
                Payment(
                    customer_id=tx.customer_id,
                    transaction_id=tx.id,
                    amount=tx.amount,
                    payment_method=payment_method,
                    notes=tx.description,
                    is_demo=tx.is_demo,
                    created_at=now_karachi(),
                )
            )
    log_audit(
        db,
        entity_type="transaction",
        entity_id=tx.id,
        action="transaction_confirmed_by_owner",
        details={"customer_id": tx.customer_id, "amount": str(tx.amount), "tx_type": tx.tx_type},
    )
    db.commit()
    db.refresh(tx)
    return tx


def reject_pending_transaction(db: Session, tx_id: int) -> Transaction:
    tx = db.get(Transaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    if tx.confirmation_status != "pending":
        raise HTTPException(status_code=400, detail=f"Transaction is already {tx.confirmation_status}.")
    tx.confirmation_status = "rejected"
    log_audit(
        db,
        entity_type="transaction",
        entity_id=tx.id,
        action="transaction_rejected_by_owner",
        details={"customer_id": tx.customer_id, "amount": str(tx.amount)},
    )
    db.commit()
    db.refresh(tx)
    return tx


def reverse_transaction(db: Session, tx_id: int, reason: str, idempotency_key: Optional[str] = None) -> Transaction:
    ref_tx = db.get(Transaction, tx_id)
    if not ref_tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")
    payload = TransactionCreate(
        customer_id=ref_tx.customer_id,
        tx_type="reversal",
        amount=abs(Decimal(str(ref_tx.amount))),
        description=f"Reversal of TX #{ref_tx.id}: {reason.strip()}",
        entry_source="manual",
        confirmation_status="confirmed",
        reference_tx_id=ref_tx.id,
        idempotency_key=idempotency_key,
        is_demo=ref_tx.is_demo,
        send_whatsapp=False,
    )
    return record_transaction(db, payload)


def get_dashboard_metrics(db: Session) -> dict:
    now_dt = now_karachi()
    today = now_dt.date()
    month_start = today.replace(day=1)

    customers = db.query(Customer).order_by(Customer.id.asc()).all()
    customer_outs = [serialize_customer(db, c) for c in customers]

    confirmed_txs = (
        db.query(Transaction)
        .filter(Transaction.confirmation_status == "confirmed")
        .order_by(desc(Transaction.tx_date), desc(Transaction.id))
        .all()
    )
    tx_by_id = {t.id: t for t in confirmed_txs}

    def _effective_credit_payment(tx_list: list[Transaction]) -> tuple[Decimal, Decimal]:
        c_sum = Decimal("0.00")
        p_sum = Decimal("0.00")
        for t in tx_list:
            amt = Decimal(str(t.amount))
            if t.tx_type == "credit":
                c_sum += amt
            elif t.tx_type == "payment":
                p_sum += amt
            elif t.tx_type == "reversal" and t.reference_tx_id:
                ref = tx_by_id.get(t.reference_tx_id)
                if ref:
                    if ref.tx_type == "credit":
                        c_sum -= amt
                    elif ref.tx_type == "payment":
                        p_sum -= amt
        return c_sum, p_sum

    today_txs = [t for t in confirmed_txs if t.tx_date == today]
    month_txs = [t for t in confirmed_txs if t.tx_date >= month_start]
    today_credit, today_payments = _effective_credit_payment(today_txs)
    monthly_credit, monthly_payments = _effective_credit_payment(month_txs)

    total_outstanding = sum((c.current_balance for c in customer_outs), 0.0)
    near_limit = [c for c in customer_outs if c.near_limit or c.over_limit]
    over_limit = [c for c in customer_outs if c.over_limit]
    top_outstanding = sorted(
        [c for c in customer_outs if c.current_balance > 0],
        key=lambda c: c.current_balance,
        reverse=True,
    )[:5]

    # 7-day chart in Asia/Karachi
    daily_chart = []
    for offset in range(6, -1, -1):
        d = today - timedelta(days=offset)
        day_txs = [t for t in confirmed_txs if t.tx_date == d]
        dc, dp = _effective_credit_payment(day_txs)
        daily_chart.append(
            {
                "date": d.strftime("%d %b"),
                "iso_date": d.isoformat(),
                "credit": float(dc),
                "payments": float(dp),
            }
        )

    recent_serialized = [serialize_transaction(db, t) for t in confirmed_txs[:12]]
    has_demo_data = any(c.is_demo for c in customers)

    return {
        "total_customers": len(customer_outs),
        "total_outstanding_credit": round(total_outstanding, 2),
        "today_credit": float(today_credit),
        "today_payments": float(today_payments),
        "monthly_credit": float(monthly_credit),
        "monthly_payments": float(monthly_payments),
        "customers_near_limit_count": len(near_limit),
        "customers_over_limit_count": len(over_limit),
        "recent_transactions": recent_serialized,
        "top_outstanding_customers": top_outstanding,
        "customers_near_limit": near_limit,
        "daily_chart": daily_chart,
        "has_demo_data": has_demo_data,
    }


def seed_initial_data(db: Session) -> None:
    """Seed NotificationSetting and 5 clearly-marked demo Pakistani retail customers if DB is empty."""
    setting = db.get(NotificationSetting, 1)
    if not setting:
        db.add(NotificationSetting(id=1))
        db.commit()

    if db.query(Customer).count() > 0:
        return

    rng = random.Random(42)
    now_dt = now_karachi()
    today = now_dt.date()

    demo_customers = [
        {
            "full_name": "Shahmeer",
            "phone_number": "+923036584161",
            "address": "House 14, Gulberg III, Lahore",
            "whatsapp_consent": True,
            "txs": [
                ("credit", Decimal("500.00"), "Demo: Cooking oil & atta", today - timedelta(days=9)),
                ("credit", Decimal("1000.00"), "Demo: Tea, sugar & rice", today - timedelta(days=5)),
                ("credit", Decimal("1580.00"), "Demo: Monthly grocery items", today - timedelta(days=2)),
                ("payment", Decimal("1000.00"), "Demo: Cash partial payment", today - timedelta(days=1)),
            ],
        },
        {
            "full_name": "Aqib",
            "phone_number": "+923447425015",
            "address": "Street 4, Model Town, Lahore",
            "whatsapp_consent": True,
            "txs": [
                ("credit", Decimal("4500.00"), "Demo: Bulk flour & pulses", today - timedelta(days=10)),
                ("credit", Decimal("3200.00"), "Demo: Dairy & beverages", today - timedelta(days=4)),
                ("payment", Decimal("2000.00"), "Demo: EasyPaisa payment", today - timedelta(days=2)),
            ],
        },
        {
            "full_name": "Ammar",
            "phone_number": "+923092450891",
            "address": "Block B, Johar Town, Lahore",
            "whatsapp_consent": True,
            "txs": [
                ("credit", Decimal("8900.00"), "Demo: Family ration pack", today - timedelta(days=6)),
                ("credit", Decimal("4100.00"), "Demo: Spices & dry fruits", today - timedelta(days=1)),
                ("payment", Decimal("1500.00"), "Demo: Cash payment", today),
            ],
        },
        {
            "full_name": "Hassan",
            "phone_number": "+923234192872",
            "address": "Main Bazar, Township, Lahore",
            "whatsapp_consent": False,
            "txs": [
                ("credit", Decimal("2400.00"), "Demo: Snacks & cold drinks", today - timedelta(days=7)),
                ("payment", Decimal("2400.00"), "Demo: Full cash settlement", today - timedelta(days=3)),
            ],
        },
        {
            "full_name": "Saleh",
            "phone_number": "+923204464446",
            "address": "Sector C, Bahria Town, Lahore",
            "whatsapp_consent": True,
            "txs": [
                ("credit", Decimal("6500.00"), "Demo: Household essentials", today - timedelta(days=8)),
                ("credit", Decimal("3800.00"), "Demo: Bakery & frozen items", today),
                ("payment", Decimal("1000.00"), "Demo: Partial cash payment", today),
            ],
        },
    ]

    for item in demo_customers:
        # Random demonstration credit limit between Rs. 10,000 and Rs. 40,000 (step 1000)
        demo_limit = Decimal(str(rng.randrange(10000, 41000, 1000)))
        cust = Customer(
            full_name=item["full_name"],
            phone_number=item["phone_number"],
            whatsapp_number=item["phone_number"],
            address=item["address"],
            credit_limit=demo_limit,
            whatsapp_consent=item["whatsapp_consent"],
            reminder_enabled=True,
            is_demo=True,
            created_at=now_dt - timedelta(days=15),
            updated_at=now_dt,
        )
        db.add(cust)
        db.flush()

        for idx, (tx_type, amount, desc_text, d) in enumerate(item["txs"]):
            tx = Transaction(
                customer_id=cust.id,
                tx_type=tx_type,
                amount=amount,
                description=desc_text,
                tx_date=d,
                tx_time=f"{10 + idx:02d}:15:00",
                created_at=datetime.combine(d, datetime.min.time()) + timedelta(hours=10 + idx),
                entry_source="manual",
                confirmation_status="confirmed",
                is_demo=True,
            )
            db.add(tx)
            db.flush()
            if tx_type == "payment":
                db.add(
                    Payment(
                        customer_id=cust.id,
                        transaction_id=tx.id,
                        amount=amount,
                        payment_method="cash",
                        notes=desc_text,
                        is_demo=True,
                        created_at=tx.created_at,
                    )
                )

    log_audit(
        db,
        entity_type="system",
        entity_id=None,
        action="seeded_demo_data",
        details={"demo_customers": 5},
        actor="system",
    )
    db.commit()
