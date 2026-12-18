from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..models import AIActivityLog
from ..services.ai_service import (
    answer_business_chatbot,
    extract_receipt_from_image,
    extract_transaction_from_text,
    generate_daily_business_report,
    transcribe_and_extract_voice,
)

router = APIRouter(prefix="/api/ai", tags=["AI Intelligence"])


class TextCommandIn(BaseModel):
    command: str = Field(..., min_length=2, max_length=1000)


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
    return extract_transaction_from_text(db, payload.command, source="text")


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
