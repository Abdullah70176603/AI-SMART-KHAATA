from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..models import AuditLog, MessageLog, NotificationSetting
from ..schemas import DashboardSummary
from ..services.ledger import get_dashboard_metrics

router = APIRouter(prefix="/api/dashboard", tags=["Dashboard"])


@router.get("/summary", response_model=DashboardSummary)
def dashboard_summary(db: Session = Depends(get_db)):
    metrics = get_dashboard_metrics(db)
    total_msgs = db.query(MessageLog).count()
    submitted_msgs = db.query(MessageLog).filter(MessageLog.status == "submitted").count()
    delivered_msgs = db.query(MessageLog).filter(MessageLog.status.in_(["delivered", "read"])).count()
    failed_msgs = db.query(MessageLog).filter(MessageLog.status == "failed").count()
    last_msg = db.query(MessageLog).order_by(MessageLog.created_at.desc()).first()
    setting = db.get(NotificationSetting, 1)

    metrics["whatsapp_summary"] = {
        "total_messages": total_msgs,
        "submitted_messages": submitted_msgs,
        "delivered_messages": delivered_msgs,
        "failed_messages": failed_msgs,
        "pause_all_automated": setting.pause_all_automated if setting else False,
        "last_message_at": last_msg.created_at.isoformat() if last_msg else None,
        "ultramsg_configured": get_settings().ultramsg_configured,
    }
    return metrics


@router.get("/audit-logs")
def get_audit_logs(limit: int = 50, db: Session = Depends(get_db)):
    logs = db.query(AuditLog).order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(limit).all()
    return [
        {
            "id": l.id,
            "entity_type": l.entity_type,
            "entity_id": l.entity_id,
            "action": l.action,
            "actor": l.actor,
            "details_json": l.details_json,
            "created_at": l.created_at.isoformat(),
        }
        for l in logs
    ]
