from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..models import Customer, MessageLog
from ..services.ledger import compute_customer_totals
from ..services.ultramsg import (
    get_instance_status,
    get_or_create_settings,
    process_ultramsg_webhook,
    retry_failed_messages,
    send_bulk_reminders,
    send_customer_reminder,
    verify_webhook_secret,
)

router = APIRouter(prefix="/api/whatsapp", tags=["WhatsApp (UltraMsg)"])


class ReminderRequest(BaseModel):
    customer_id: int
    message_type: str = "manual_reminder"


class SettingsUpdate(BaseModel):
    pause_all_automated: Optional[bool] = None
    monthly_reminder_enabled: Optional[bool] = None
    daily_reminder_enabled: Optional[bool] = None
    rate_limit_seconds: Optional[float] = None


@router.get("/instance-status")
def whatsapp_instance_status():
    return get_instance_status()


@router.get("/dashboard")
def whatsapp_dashboard(db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    logs = db.query(MessageLog).order_by(MessageLog.created_at.desc(), MessageLog.id.desc()).limit(100).all()
    customers = db.query(Customer).all()

    outstanding_customers = []
    pending_reminders = 0
    for c in customers:
        bal = float(compute_customer_totals(db, c.id)["current_balance"])
        if bal > 0:
            outstanding_customers.append(
                {
                    "id": c.id,
                    "full_name": c.full_name,
                    "whatsapp_number": c.whatsapp_number,
                    "current_balance": bal,
                    "whatsapp_consent": c.whatsapp_consent,
                    "reminder_enabled": c.reminder_enabled,
                }
            )
            if c.whatsapp_consent and c.reminder_enabled:
                pending_reminders += 1

    total_messages = db.query(MessageLog).count()
    submitted = db.query(MessageLog).filter(MessageLog.status == "submitted").count()
    delivered = db.query(MessageLog).filter(MessageLog.status.in_(["delivered", "read"])).count()
    failed = db.query(MessageLog).filter(MessageLog.status == "failed").count()
    last_msg = db.query(MessageLog).order_by(MessageLog.created_at.desc()).first()

    return {
        "configured": get_settings().ultramsg_configured,
        "provider": "UltraMsg (Primary)",
        "stats": {
            "total_messages": total_messages,
            "submitted_messages": submitted,
            "delivered_messages": delivered,
            "failed_messages": failed,
            "pending_reminders": pending_reminders,
            "customers_with_outstanding": len(outstanding_customers),
            "last_message_date": last_msg.created_at.isoformat() if last_msg else None,
        },
        "settings": {
            "pause_all_automated": setting.pause_all_automated,
            "monthly_reminder_enabled": setting.monthly_reminder_enabled,
            "monthly_reminder_day": setting.monthly_reminder_day,
            "daily_reminder_enabled": setting.daily_reminder_enabled,
            "rate_limit_seconds": float(setting.rate_limit_seconds),
        },
        "outstanding_customers": outstanding_customers,
        "logs": [
            {
                "id": l.id,
                "customer_id": l.customer_id,
                "customer_name": l.customer.full_name if l.customer else f"Customer #{l.customer_id}",
                "message_type": l.message_type,
                "recipient_phone": l.recipient_phone,
                "message_body": l.message_body,
                "provider_message_id": l.provider_message_id,
                "status": l.status,
                "error_message": l.error_message,
                "retry_count": l.retry_count,
                "created_at": l.created_at.isoformat(),
            }
            for l in logs
        ],
    }


@router.patch("/settings")
def update_whatsapp_settings(payload: SettingsUpdate, db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    if payload.pause_all_automated is not None:
        setting.pause_all_automated = payload.pause_all_automated
    if payload.monthly_reminder_enabled is not None:
        setting.monthly_reminder_enabled = payload.monthly_reminder_enabled
    if payload.daily_reminder_enabled is not None:
        setting.daily_reminder_enabled = payload.daily_reminder_enabled
    if payload.rate_limit_seconds is not None:
        setting.rate_limit_seconds = max(0.5, min(payload.rate_limit_seconds, 10.0))
    db.commit()
    db.refresh(setting)
    return {
        "pause_all_automated": setting.pause_all_automated,
        "monthly_reminder_enabled": setting.monthly_reminder_enabled,
        "daily_reminder_enabled": setting.daily_reminder_enabled,
        "rate_limit_seconds": float(setting.rate_limit_seconds),
    }


@router.post("/send-reminder")
def send_manual_reminder(payload: ReminderRequest, db: Session = Depends(get_db)):
    log = send_customer_reminder(db, payload.customer_id, message_type=payload.message_type, is_automated=False)
    return {"id": log.id, "status": log.status, "error_message": log.error_message, "provider_message_id": log.provider_message_id}


@router.post("/send-all-reminders")
def send_all_pending(db: Session = Depends(get_db)):
    return send_bulk_reminders(db, message_type="manual_reminder", is_automated=False)


@router.post("/retry-failed")
def retry_failed(log_id: Optional[int] = Query(default=None), db: Session = Depends(get_db)):
    return retry_failed_messages(db, log_id=log_id)


@router.post("/pause-all")
def pause_all(db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    setting.pause_all_automated = True
    db.commit()
    return {"pause_all_automated": True}


@router.post("/resume-all")
def resume_all(db: Session = Depends(get_db)):
    setting = get_or_create_settings(db)
    setting.pause_all_automated = False
    db.commit()
    return {"pause_all_automated": False}


@router.post("/webhook")
async def ultramsg_webhook(
    request: Request,
    secret: Optional[str] = Query(default=None),
    x_webhook_secret: Optional[str] = Header(default=None),
    x_ultramsg_signature: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    raw_body = await request.body()
    if not verify_webhook_secret(x_webhook_secret or secret, raw_body, x_ultramsg_signature):
        raise HTTPException(status_code=403, detail="Invalid UltraMsg webhook secret.")
    payload = await request.json()
    updated = process_ultramsg_webhook(db, payload)
    return {"received": True, "updated_log_id": updated.id if updated else None, "status": updated.status if updated else None}
