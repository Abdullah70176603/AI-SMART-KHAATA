from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from ..config import get_settings
from ..database import SessionLocal
from .ultramsg import get_or_create_settings, send_bulk_reminders

_scheduler: BackgroundScheduler | None = None


def _run_monthly_reminders():
    db = SessionLocal()
    try:
        setting = get_or_create_settings(db)
        if setting.pause_all_automated or not setting.monthly_reminder_enabled:
            return
        send_bulk_reminders(db, message_type="monthly_reminder", is_automated=True)
    finally:
        db.close()


def _run_daily_reminders():
    db = SessionLocal()
    try:
        setting = get_or_create_settings(db)
        if setting.pause_all_automated or not setting.daily_reminder_enabled:
            return
        send_bulk_reminders(db, message_type="daily_reminder", is_automated=True)
    finally:
        db.close()


def start_scheduler() -> None:
    global _scheduler
    if _scheduler is not None and _scheduler.running:
        return
    tz = get_settings().tz
    _scheduler = BackgroundScheduler(timezone=tz)
    # 1st of every month at 10:00 AM Asia/Karachi
    _scheduler.add_job(
        _run_monthly_reminders,
        CronTrigger(day=1, hour=10, minute=0, timezone=tz),
        id="monthly_udhaar_reminders",
        replace_existing=True,
    )
    # Optional daily reminder check at 10:30 AM Asia/Karachi
    _scheduler.add_job(
        _run_daily_reminders,
        CronTrigger(hour=10, minute=30, timezone=tz),
        id="daily_udhaar_reminders",
        replace_existing=True,
    )
    _scheduler.start()


def stop_scheduler() -> None:
    global _scheduler
    if _scheduler is not None and _scheduler.running:
        _scheduler.shutdown(wait=False)
        _scheduler = None
