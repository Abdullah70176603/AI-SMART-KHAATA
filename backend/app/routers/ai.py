from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..models import AIActivityLog
from ..services.ai_service import (
    answer_business_chatbot,
    cancel_pending_voice_session,
    complete_pending_voice_customer,
    extract_receipt_from_image,
    extract_transaction_from_text,
    generate_daily_business_report,
    mark_pending_voice_completed,
    transcribe_and_extract_voice,
    transcribe_voice_only,
)

router = APIRouter(prefix="/api/ai", tags=["AI Intelligence"])


class TextCommandIn(BaseModel):
    command: str = Field(..., min_length=2, max_length=1000)
    output_language: str | None = None
    source: str = "text"


class VoiceCustomerPhoneIn(BaseModel):
    phone_number: str = Field(..., min_length=7, max_length=32)


class ChatQueryIn(BaseModel):
    question: str = Field(..., min_length=2, max_length=1000)


@router.get("/status")
def ai_status():
    s = get_settings()
    return {
        "openai_configured": s.openai_configured,
        "text_model": s.OPENAI_TEXT_MODEL,
        "vision_model": s.OPENAI_VISION_MODEL,
        "stt_model": s.OPENAI_STT_MODEL,
    }


@router.post("/parse-text")
def parse_text_command(payload: TextCommandIn, db: Session = Depends(get_db)):
    return extract_transaction_from_text(
        db,
        payload.command,
        source=payload.source or "text",
        output_language=payload.output_language,
    )


@router.post("/voice-pending/{session_token}/complete-customer")
def complete_voice_customer(
    session_token: str,
    payload: VoiceCustomerPhoneIn,
    db: Session = Depends(get_db),
):
    return complete_pending_voice_customer(db, session_token, payload.phone_number)


@router.post("/voice-pending/{session_token}/cancel")
def cancel_voice_pending(session_token: str, db: Session = Depends(get_db)):
    return cancel_pending_voice_session(db, session_token)


@router.post("/voice-pending/{session_token}/mark-completed")
def complete_voice_pending(session_token: str, db: Session = Depends(get_db)):
    return mark_pending_voice_completed(db, session_token)


@router.post("/transcribe-voice")
async def transcribe_voice_fast(
    file: UploadFile = File(...),
    output_language: str = Form(default="roman_urdu"),
    db: Session = Depends(get_db),
):
    audio_bytes = await file.read()
    return transcribe_voice_only(
        db,
        audio_bytes,
        file.filename or "recording.webm",
        output_language=output_language,
    )


@router.post("/parse-voice")
async def parse_voice_command(
    file: UploadFile = File(...),
    output_language: str = Form(default="roman_urdu"),
    db: Session = Depends(get_db),
):
    audio_bytes = await file.read()
    return transcribe_and_extract_voice(
        db,
        audio_bytes,
        file.filename or "recording.webm",
        output_language=output_language,
    )


@router.post("/parse-receipt")
async def parse_receipt_image(file: UploadFile = File(...), db: Session = Depends(get_db)):
    image_bytes = await file.read()
    return extract_receipt_from_image(db, image_bytes, file.content_type or "image/jpeg")


@router.post("/chatbot")
def business_chatbot(payload: ChatQueryIn, db: Session = Depends(get_db)):
    return answer_business_chatbot(db, payload.question)


@router.get("/daily-report")
def daily_report(db: Session = Depends(get_db)):
    return generate_daily_business_report(db)


@router.get("/activity-logs")
def activity_logs(limit: int = 30, db: Session = Depends(get_db)):
    logs = db.query(AIActivityLog).order_by(AIActivityLog.created_at.desc(), AIActivityLog.id.desc()).limit(limit).all()
    return [
        {
            "id": l.id,
            "feature": l.feature,
            "input_summary": l.input_summary,
            "output_summary": l.output_summary,
            "model_used": l.model_used,
            "status": l.status,
            "created_at": l.created_at.isoformat(),
        }
        for l in logs
    ]
