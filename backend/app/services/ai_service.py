import base64
import json
import re
import time
import uuid
from decimal import Decimal
from functools import lru_cache
from typing import Optional
import httpx
from fastapi import HTTPException
from openai import OpenAI
from sqlalchemy import desc
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import AIActivityLog, Customer, PendingVoiceSession, Transaction, now_karachi
from .ledger import (
    compute_customer_totals,
    get_dashboard_metrics,
    log_audit,
    normalize_pakistani_phone,
    serialize_customer,
)


@lru_cache(maxsize=4)
def _get_openai_client(api_key: str) -> OpenAI:
    """Reuse persistent HTTP/TLS connection pool to eliminate handshake latency."""
    return OpenAI(
        api_key=api_key,
        http_client=httpx.Client(timeout=25.0),
    )


def _log_ai(
    db: Session,
    feature: str,
    input_summary: str,
    output_summary: str,
    model_used: str,
    status: str = "success",
) -> None:
    db.add(
        AIActivityLog(
            feature=feature,
            input_summary=input_summary[:1000],
            output_summary=output_summary[:2000],
            model_used=model_used,
            status=status,
            created_at=now_karachi(),
        )
    )
    db.commit()


def _match_customer(db: Session, name_hint: Optional[str]) -> Optional[dict]:
    """Careful exact / whole-word customer matching; never merges distinct people with similar names."""
    if not name_hint:
        return None
    raw_hint = name_hint.strip()
    hint = _URDU_NAME_ALIASES.get(raw_hint, raw_hint).lower()
    customers = db.query(Customer).all()
    for c in customers:
        full = c.full_name.lower()
        tokens = full.split()
        if full == hint or hint in tokens:
            totals = compute_customer_totals(db, c.id)
            return {
                "id": c.id,
                "full_name": c.full_name,
                "phone_number": c.phone_number,
                "current_balance": float(totals["current_balance"]),
                "credit_limit": float(c.credit_limit),
            }
    return None


_URDU_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_URDU_NAME_ALIASES = {
    "شاہ میر": "shahmeer",
    "شاہمیر": "shahmeer",
    "شہیر": "shahmeer",
    "عاقب": "aqib",
    "عمار": "ammar",
    "حسن": "hassan",
    "صالح": "saleh",
    "علی": "ali",
    "احمد": "ahmed",
}


def _normalize_digits(text: str) -> str:
    return text.translate(_URDU_DIGITS)


def _rule_parse_command(db: Session, text: str) -> dict:
    """Deterministic Urdu / Roman Urdu / English parser for instant extraction."""
    raw = text.strip()
    norm_text = _normalize_digits(raw)
    lower = norm_text.lower()
    for urdu_name, roman_name in _URDU_NAME_ALIASES.items():
        if urdu_name in norm_text:
            lower = f"{lower} {roman_name}"
    amount_match = re.search(r"(?:rs\.?|pkr|rupay|rupees|روپے)?\s*([\d,]+(?:\.\d{1,2})?)", lower)
    amount = float(amount_match.group(1).replace(",", "")) if amount_match else None

    customers = db.query(Customer).all()
    matched = None
    for c in customers:
        tokens = [t.lower() for t in c.full_name.split() if len(t) >= 2]
        if re.search(rf"\b{re.escape(c.full_name.lower())}\b", lower) or any(
            re.search(rf"\b{re.escape(t)}\b", lower) for t in tokens
        ):
            totals = compute_customer_totals(db, c.id)
            matched = {
                "id": c.id,
                "full_name": c.full_name,
                "phone_number": c.phone_number,
                "current_balance": float(totals["current_balance"]),
                "credit_limit": float(c.credit_limit),
            }
            break

    detected_name = matched["full_name"] if matched else None
    if detected_name is None:
        # Capture leading name before "ka/ke/ki/ne" or English "to/for <Name> account"
        name_hint = re.match(
            r"^\s*([A-Za-z\u0600-\u06FF]+(?:\s+[A-Za-z\u0600-\u06FF]+)?)\s+(?:ka|ke|ki|ne|کا|کے|کی|نے)\b",
            raw,
            re.IGNORECASE,
        )
        if name_hint:
            detected_name = name_hint.group(1).strip()
        else:
            eng_hint = re.search(
                r"\b(?:to|for)\s+([A-Za-z][A-Za-z\s'-]{1,40}?)(?:'s)?\s+(?:account|khata)\b",
                raw,
                re.IGNORECASE,
            )
            if eng_hint:
                detected_name = eng_hint.group(1).strip()

    has_credit_word = bool(
        re.search(r"\b(udhaar|udhar|credit|add|borrow|khata)\b", lower)
        or any(w in lower for w in ("ادھار", "شامل"))
    )
    has_payment_word = bool(
        re.search(r"\b(payment|pay|paid|diye|diya|wapas|jama|receive|received|clear|di hain|kar di)\b", lower)
        or any(w in lower for w in ("پیمنٹ", "دیے", "دیا", "جمع", "واپس"))
    )

    is_balance_query = (
        bool(re.search(r"\b(balance|batao|kitna|hisaab|total)\b", lower) or any(w in lower for w in ("بیلنس", "حساب", "کتنا", "بتاؤ")))
        and not (has_credit_word or has_payment_word)
    )
    if (re.search(r"\b(balance|batao|kitna)\b", lower) or any(w in lower for w in ("بیلنس", "کتنا", "بتاؤ"))) and amount is None:
        is_balance_query = True

    if is_balance_query:
        return {
            "intent": "balance_query",
            "tx_type": None,
            "amount": None,
            "customer_name_detected": detected_name,
            "matched_customer": matched,
            "description": raw,
            "requires_confirmation": False,
            "mode": "fast_local_rule",
        }

    # Explicit credit word beats generic payment word unless no credit word exists
    tx_type = "payment" if (has_payment_word and not re.search(r"\b(udhaar|udhar|credit)\b", lower) and "ادھار" not in lower) else "credit"

    return {
        "intent": "transaction_draft",
        "tx_type": tx_type,
        "amount": amount,
        "customer_name_detected": detected_name,
        "matched_customer": matched,
        "description": raw,
        "requires_confirmation": True,
        "mode": "fast_local_rule",
    }


def _attach_pending_customer_session(
    db: Session,
    result: dict,
    transcript: str,
    lang_mode: str = "roman_urdu",
) -> dict:
    """
    When a voice transaction mentions a customer who does not exist in DB yet,
    persist a PendingVoiceSession so the shopkeeper only needs to enter the mobile number
    and the original voice transaction resumes automatically without re-recording.
    """
    detected_name = (result.get("customer_name_detected") or "").strip()
    if (
        result.get("intent") == "transaction_draft"
        and result.get("matched_customer") is None
        and detected_name
    ):
        amt_val = result.get("amount")
        session = PendingVoiceSession(
            session_token=uuid.uuid4().hex,
            transcript=transcript or result.get("description") or "",
            output_language=lang_mode or "roman_urdu",
            customer_name=detected_name,
            tx_type=result.get("tx_type") or "credit",
            amount=Decimal(str(amt_val)).quantize(Decimal("0.01")) if amt_val is not None else None,
            description=result.get("description") or transcript or "",
            status="awaiting_phone",
            created_at=now_karachi(),
        )
        db.add(session)
        db.commit()
        db.refresh(session)
        result["new_customer_required"] = True
        result["pending_session_token"] = session.session_token
        result["prompt_message"] = (
            f"New customer detected: {session.customer_name}. Please enter mobile number."
        )
    else:
        result["new_customer_required"] = False
        result["pending_session_token"] = None
    return result


def complete_pending_voice_customer(
    db: Session,
    session_token: str,
    phone_number: str,
) -> dict:
    session = (
        db.query(PendingVoiceSession)
        .filter(PendingVoiceSession.session_token == session_token)
        .first()
    )
    if not session:
        raise HTTPException(status_code=404, detail="Pending voice session not found.")
    if session.status == "cancelled":
        raise HTTPException(status_code=400, detail="This pending voice transaction was cancelled.")

    # Idempotency on retry: never create duplicate customers for the same pending session
    if session.created_customer_id is not None:
        existing_created = db.get(Customer, session.created_customer_id)
        if existing_created:
            cust_out = serialize_customer(db, existing_created)
            return {
                "customer": cust_out.model_dump(),
                "pending_session_token": session.session_token,
                "tx_type": session.tx_type,
                "amount": float(session.amount) if session.amount is not None else None,
                "description": session.description,
                "transcript": session.transcript,
                "output_language": session.output_language,
                "status": session.status,
            }

    norm_phone = normalize_pakistani_phone(phone_number)
    conflict = db.query(Customer).filter(Customer.phone_number == norm_phone).first()
    if conflict:
        raise HTTPException(
            status_code=409,
            detail=f"Mobile number {norm_phone} already belongs to {conflict.full_name}. Please enter a new number or select {conflict.full_name}.",
        )

    customer = Customer(
        full_name=session.customer_name,
        phone_number=norm_phone,
        whatsapp_number=norm_phone,
        credit_limit=Decimal("20000.00"),
        whatsapp_consent=True,
        reminder_enabled=True,
        is_demo=False,
        created_at=now_karachi(),
        updated_at=now_karachi(),
    )
    db.add(customer)
    db.flush()
    session.created_customer_id = customer.id
    session.status = "ready_for_confirmation"
    log_audit(
        db,
        entity_type="customer",
        entity_id=customer.id,
        action="customer_created_via_voice",
        details={
            "full_name": customer.full_name,
            "phone_number": norm_phone,
            "pending_session_token": session.session_token,
        },
    )
    db.commit()
    db.refresh(customer)
    cust_out = serialize_customer(db, customer)
    return {
        "customer": cust_out.model_dump(),
        "pending_session_token": session.session_token,
        "tx_type": session.tx_type,
        "amount": float(session.amount) if session.amount is not None else None,
        "description": session.description,
        "transcript": session.transcript,
        "output_language": session.output_language,
        "status": session.status,
    }


def cancel_pending_voice_session(db: Session, session_token: str) -> dict:
    session = (
        db.query(PendingVoiceSession)
        .filter(PendingVoiceSession.session_token == session_token)
        .first()
    )
    if not session:
        raise HTTPException(status_code=404, detail="Pending voice session not found.")
    if session.status not in ("completed", "cancelled"):
        session.status = "cancelled"
        db.commit()
    return {"pending_session_token": session_token, "status": session.status}


def mark_pending_voice_completed(db: Session, session_token: str) -> dict:
    session = (
        db.query(PendingVoiceSession)
        .filter(PendingVoiceSession.session_token == session_token)
        .first()
    )
    if session and session.status != "cancelled":
        session.status = "completed"
        db.commit()
    return {"pending_session_token": session_token, "status": session.status if session else "unknown"}


def extract_transaction_from_text(
    db: Session,
    command_text: str,
    source: str = "text",
    output_language: Optional[str] = None,
) -> dict:
    settings = get_settings()
    text = command_text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Command text cannot be empty.")

    customer_names = [c.full_name for c in db.query(Customer).all()]

    if not settings.openai_configured:
        parsed = _rule_parse_command(db, text)
        if source == "voice":
            _attach_pending_customer_session(db, parsed, text, output_language or "roman_urdu")
        _log_ai(db, source, text, json.dumps(parsed), "rule-fallback", "success")
        return parsed

    client = _get_openai_client(settings.OPENAI_API_KEY)
    lang_instruction = ""
    if output_language == "english":
        lang_instruction = "Also include 'formatted_transcript' translated into concise English. "
    elif output_language == "roman_urdu":
        lang_instruction = "Also include 'formatted_transcript' transliterated strictly into Roman Urdu (Latin script). "
    elif output_language == "urdu":
        lang_instruction = "Also include 'formatted_transcript' written in native Urdu script. "

    system_prompt = (
        "You are an extraction engine for AL JANNAT Store (Pakistani retail store, currency PKR). "
        "Customers may speak Urdu, Roman Urdu, or English. "
        f"Known customers: {', '.join(customer_names) or 'None'}. "
        f"{lang_instruction}"
        "Return strict JSON with keys: "
        '{"intent": "transaction_draft" | "balance_query", '
        '"tx_type": "credit" | "payment" | null, '
        '"customer_name": string | null, '
        '"amount": number | null, '
        '"description": string, '
        '"formatted_transcript": string}. '
        "Always extract the customer_name spoken/written in the command even if they are a brand-new customer not in Known customers yet. "
        "Words like udhaar/udhar/credit/add mean tx_type='credit'. "
        "Words like payment/diye/jama/paid/receive mean tx_type='payment'. "
        "Questions asking balance/kitna udhaar mean intent='balance_query'."
    )
    try:
        resp = client.chat.completions.create(
            model=settings.OPENAI_TEXT_MODEL,
            response_format={"type": "json_object"},
            temperature=0,
            max_tokens=160,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": text},
            ],
        )
        raw_json = resp.choices[0].message.content or "{}"
        data = json.loads(raw_json)
        detected_name = data.get("customer_name") or _rule_parse_command(db, text).get("customer_name_detected")
        matched = _match_customer(db, detected_name)
        result = {
            "intent": data.get("intent", "transaction_draft"),
            "tx_type": data.get("tx_type"),
            "amount": float(data["amount"]) if data.get("amount") is not None else None,
            "customer_name_detected": detected_name,
            "matched_customer": matched,
            "description": data.get("description") or text,
            "formatted_transcript": data.get("formatted_transcript") or text,
            "requires_confirmation": data.get("intent") != "balance_query",
            "mode": "openai",
        }
        if source == "voice":
            _attach_pending_customer_session(db, result, result["formatted_transcript"], output_language or "roman_urdu")
        _log_ai(db, source, text, json.dumps(result), settings.OPENAI_TEXT_MODEL, "success")
        return result
    except Exception as exc:
        parsed = _rule_parse_command(db, text)
        if source == "voice":
            _attach_pending_customer_session(db, parsed, text, output_language or "roman_urdu")
        parsed["openai_fallback_reason"] = str(exc)[:200]
        _log_ai(db, source, text, json.dumps(parsed), "rule-fallback", "fallback")
        return parsed


def _run_stt(
    db: Session,
    audio_bytes: bytes,
    filename: str,
    output_language: str = "roman_urdu",
) -> tuple[str, str, int]:
    settings = get_settings()
    if not settings.openai_configured:
        raise HTTPException(
            status_code=503,
            detail="OPENAI_API_KEY is not configured in .env. Please add your OpenAI key to use voice transcription.",
        )
    if not audio_bytes or len(audio_bytes) < 100:
        raise HTTPException(status_code=400, detail="Audio recording is empty or too short.")

    t_start = time.perf_counter()
    client = _get_openai_client(settings.OPENAI_API_KEY)
    customer_names = [c.full_name for c in db.query(Customer).all()]
    names_hint = ", ".join(customer_names)

    lang_mode = (output_language or "roman_urdu").lower()
    if lang_mode not in ("roman_urdu", "english", "urdu"):
        lang_mode = "roman_urdu"

    configured_model = settings.OPENAI_STT_MODEL.strip() or "gpt-4o-mini-transcribe"
    # Upgrade legacy whisper-1 default to gpt-4o-mini-transcribe for ~2x faster STT + direct script control
    stt_model = "gpt-4o-mini-transcribe" if configured_model == "whisper-1" else configured_model
    stt_kwargs: dict = {
        "model": stt_model,
        "file": (filename or "voice.webm", audio_bytes),
    }

    if lang_mode == "english":
        stt_kwargs["language"] = "en"
        stt_kwargs["prompt"] = f"English retail khata command. Customers: {names_hint}."
    elif lang_mode == "urdu":
        stt_kwargs["language"] = "ur"
        stt_kwargs["prompt"] = f"اردو کھاتہ کمانڈ۔ کسٹمرز: {names_hint}۔"
    else:
        stt_kwargs["prompt"] = f"Roman Urdu only (Latin alphabet). Customers: {names_hint}."

    try:
        try:
            transcription = client.audio.transcriptions.create(**stt_kwargs)
        except Exception:
            stt_kwargs = {"model": "whisper-1", "file": stt_kwargs["file"]}
            if lang_mode in ("english", "urdu"):
                stt_kwargs["language"] = "en" if lang_mode == "english" else "ur"
            transcription = client.audio.transcriptions.create(**stt_kwargs)
        transcript = (transcription.text or "").strip()
    except Exception as exc:
        _log_ai(db, "voice", filename or "audio", str(exc), settings.OPENAI_STT_MODEL, "failed")
        raise HTTPException(status_code=502, detail=f"Speech-to-text failed: {str(exc)[:250]}")

    stt_ms = int((time.perf_counter() - t_start) * 1000)
    return transcript, lang_mode, stt_ms


def transcribe_voice_only(
    db: Session,
    audio_bytes: bytes,
    filename: str,
    output_language: str = "roman_urdu",
) -> dict:
    """Single-call fast STT endpoint returning recognized text immediately + local parse if ready."""
    transcript, lang_mode, stt_ms = _run_stt(db, audio_bytes, filename, output_language)
    has_urdu_script = bool(re.search(r"[\u0600-\u06FF]", transcript))

    fast = _rule_parse_command(db, transcript)
    script_matches = not (lang_mode in ("roman_urdu", "english") and has_urdu_script)
    resolved_locally = (
        bool(transcript)
        and script_matches
        and (fast["matched_customer"] is not None or fast["customer_name_detected"] is not None)
        and (fast["amount"] is not None or fast["intent"] == "balance_query")
    )
    if resolved_locally:
        fast["transcript"] = transcript
        fast["output_language"] = lang_mode
        fast["latency_ms"] = stt_ms
        fast["mode"] = "stt_fast_local_extract"
        _attach_pending_customer_session(db, fast, transcript, lang_mode)
        _log_ai(db, "voice", transcript, json.dumps(fast), get_settings().OPENAI_STT_MODEL, "success")

    return {
        "transcript": transcript,
        "output_language": lang_mode,
        "stt_latency_ms": stt_ms,
        "needs_llm_extraction": not resolved_locally,
        "draft": fast if resolved_locally else None,
    }


def transcribe_and_extract_voice(
    db: Session,
    audio_bytes: bytes,
    filename: str,
    output_language: str = "roman_urdu",
) -> dict:
    t_start = time.perf_counter()
    transcript, lang_mode, stt_ms = _run_stt(db, audio_bytes, filename, output_language)
    has_urdu_script = bool(re.search(r"[\u0600-\u06FF]", transcript))

    # Fast local path: skip 2nd OpenAI round-trip when script matches & customer/amount parsed cleanly
    if transcript and not (lang_mode in ("roman_urdu", "english") and has_urdu_script):
        fast = _rule_parse_command(db, transcript)
        if (fast["matched_customer"] is not None or fast["customer_name_detected"] is not None) and (
            fast["amount"] is not None or fast["intent"] == "balance_query"
        ):
            fast["transcript"] = transcript
            fast["output_language"] = lang_mode
            fast["latency_ms"] = stt_ms
            fast["mode"] = "stt_fast_local_extract"
            _attach_pending_customer_session(db, fast, transcript, lang_mode)
            _log_ai(db, "voice", transcript, json.dumps(fast), get_settings().OPENAI_STT_MODEL, "success")
            return fast

    extracted = extract_transaction_from_text(db, transcript, source="voice", output_language=lang_mode)
    if extracted.get("formatted_transcript"):
        transcript = extracted["formatted_transcript"]
    extracted["transcript"] = transcript
    extracted["output_language"] = lang_mode
    extracted["latency_ms"] = int((time.perf_counter() - t_start) * 1000)
    return extracted


def extract_receipt_from_image(db: Session, image_bytes: bytes, mime_type: str) -> dict:
    settings = get_settings()
    if not settings.openai_configured:
        raise HTTPException(
            status_code=503,
            detail="OPENAI_API_KEY is not configured in .env. Please add your OpenAI key to enable Vision receipt recognition.",
        )

    b64 = base64.b64encode(image_bytes).decode("utf-8")
    data_url = f"data:{mime_type or 'image/jpeg'};base64,{b64}"
    customer_names = [c.full_name for c in db.query(Customer).all()]

    client = _get_openai_client(settings.OPENAI_API_KEY)
    prompt = (
        "Extract structured retail bill/receipt details for AL JANNAT Store (PKR). "
        f"Known customers: {', '.join(customer_names) or 'None'}. "
        "Return strict JSON: "
        '{"customer_name": string | null, "items": [{"name": string, "quantity": number, "price": number}], '
        '"total_amount": number | null, "description": string, "confidence_note": string}. '
        "Never guess unreadable digits; state uncertainty in confidence_note."
    )
    try:
        resp = client.chat.completions.create(
            model=settings.OPENAI_VISION_MODEL,
            response_format={"type": "json_object"},
            temperature=0,
            messages=[
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                }
            ],
        )
        data = json.loads(resp.choices[0].message.content or "{}")
        matched = _match_customer(db, data.get("customer_name"))
        items = data.get("items") or []
        summary_desc = data.get("description") or ", ".join(
            f"{it.get('name')} x{it.get('quantity', 1)}" for it in items[:5]
        )
        result = {
            "customer_name_detected": data.get("customer_name"),
            "matched_customer": matched,
            "items": items,
            "total_amount": float(data["total_amount"]) if data.get("total_amount") is not None else None,
            "description": summary_desc or "Receipt bill items",
            "confidence_note": data.get("confidence_note", ""),
            "requires_confirmation": True,
            "mode": "openai_vision",
        }
        _log_ai(db, "image", "receipt_upload", json.dumps(result), settings.OPENAI_VISION_MODEL, "success")
        return result
    except Exception as exc:
        _log_ai(db, "image", "receipt_upload", str(exc), settings.OPENAI_VISION_MODEL, "failed")
        raise HTTPException(status_code=502, detail=f"Receipt recognition failed: {str(exc)[:250]}")


def _build_safe_db_context(db: Session) -> dict:
    """Deterministic backend queries ONLY — never arbitrary SQL."""
    metrics = get_dashboard_metrics(db)
    customers = [serialize_customer(db, c) for c in db.query(Customer).all()]
    top_payer = max(customers, key=lambda c: c.total_payments, default=None)
    top_debtor = max(customers, key=lambda c: c.current_balance, default=None)
    exceeded = [c for c in customers if c.over_limit]
    near = [c for c in customers if c.near_limit]

    return {
        "currency": "PKR (Rs.)",
        "today_credit": metrics["today_credit"],
        "today_payments": metrics["today_payments"],
        "monthly_credit": metrics["monthly_credit"],
        "monthly_payments": metrics["monthly_payments"],
        "total_outstanding_balance": metrics["total_outstanding_credit"],
        "total_customers": metrics["total_customers"],
        "highest_outstanding_customer": (
            {"name": top_debtor.full_name, "balance": top_debtor.current_balance}
            if top_debtor and top_debtor.current_balance > 0
            else None
        ),
        "top_paying_customer": (
            {"name": top_payer.full_name, "total_payments": top_payer.total_payments}
            if top_payer and top_payer.total_payments > 0
            else None
        ),
        "credit_limit_exceeded_count": len(exceeded),
        "credit_limit_exceeded_customers": [
            {"name": c.full_name, "balance": c.current_balance, "limit": c.credit_limit} for c in exceeded
        ],
        "near_limit_customers": [
            {"name": c.full_name, "balance": c.current_balance, "limit": c.credit_limit} for c in near
        ],
        "customer_balances": [
            {
                "id": c.id,
                "name": c.full_name,
                "balance": c.current_balance,
                "credit_limit": c.credit_limit,
                "total_credit": c.total_credit,
                "total_payments": c.total_payments,
            }
            for c in customers
        ],
    }


def _deterministic_chatbot_answer(question: str, ctx: dict) -> str:
    q = question.lower()
    # Specific customer lookup
    for c in ctx["customer_balances"]:
        tokens = [t.lower() for t in c["name"].split() if len(t) >= 3]
        if c["name"].lower() in q or any(re.search(rf"\b{re.escape(t)}\b", q) for t in tokens):
            return (
                f"{c['name']} ka current outstanding balance Rs. {c['balance']:,.0f} hai "
                f"(Total Credit: Rs. {c['total_credit']:,.0f}, Total Payments: Rs. {c['total_payments']:,.0f}, "
                f"Credit Limit: Rs. {c['credit_limit']:,.0f})."
            )

    if any(w in q for w in ("aaj", "today")) and any(w in q for w in ("udhaar", "udhar", "credit")):
        return f"Aaj total Rs. {ctx['today_credit']:,.0f} ka udhaar diya gaya hai."
    if any(w in q for w in ("aaj", "today")) and any(w in q for w in ("payment", "receive", "wasool")):
        return f"Aaj total Rs. {ctx['today_payments']:,.0f} payments receive hui hain."
    if any(w in q for w in ("month", "mahina", "mahine")) and any(w in q for w in ("credit", "sales", "udhaar")):
        return f"Is month ki total credit sales Rs. {ctx['monthly_credit']:,.0f} hain (Payments: Rs. {ctx['monthly_payments']:,.0f})."
    if any(w in q for w in ("sab se zyada", "highest", "top")) and any(w in q for w in ("payment", "pay")):
        tp = ctx["top_paying_customer"]
        return (
            f"Sab se zyada payments {tp['name']} ne ki hain (Rs. {tp['total_payments']:,.0f})."
            if tp
            else "Abhi tak koi payment record nahi hai."
        )
    if any(w in q for w in ("sab se zyada", "highest", "top")) and any(w in q for w in ("udhaar", "udhar", "balance")):
        td = ctx["highest_outstanding_customer"]
        return (
            f"Sab se zyada udhaar {td['name']} par hai: Rs. {td['balance']:,.0f}."
            if td
            else "Kisi customer par outstanding balance nahi hai."
        )
    if any(w in q for w in ("limit", "exceed")):
        cnt = ctx["credit_limit_exceeded_count"]
        names = ", ".join(x["name"] for x in ctx["credit_limit_exceeded_customers"]) or "None"
        return f"Credit limit exceed karne wale customers: {cnt} ({names})."
    return (
        f"AL JANNAT Store Summary — Total Outstanding: Rs. {ctx['total_outstanding_balance']:,.0f}, "
        f"Aaj ka Udhaar: Rs. {ctx['today_credit']:,.0f}, Aaj ki Payments: Rs. {ctx['today_payments']:,.0f}, "
        f"Total Customers: {ctx['total_customers']}."
    )


def answer_business_chatbot(db: Session, question: str) -> dict:
    settings = get_settings()
    ctx = _build_safe_db_context(db)

    if not settings.openai_configured:
        answer = _deterministic_chatbot_answer(question, ctx)
        _log_ai(db, "chatbot", question, answer, "deterministic-db", "success")
        return {"answer": answer, "mode": "deterministic_db_only", "facts_used": ctx}

    client = _get_openai_client(settings.OPENAI_API_KEY)
    system_prompt = (
        "You are AL JANNAT Store AI Business Assistant. Answer in helpful Roman Urdu or English matching the user's language. "
        "CRITICAL RULE: You may ONLY state numbers and customer facts present in the verified JSON database snapshot below. "
        "Never invent, estimate, or alter any financial figure.\n\n"
        f"VERIFIED DATABASE SNAPSHOT:\n{json.dumps(ctx, ensure_ascii=False)}"
    )
    try:
        resp = client.chat.completions.create(
            model=settings.OPENAI_TEXT_MODEL,
            temperature=0.2,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": question},
            ],
        )
        answer = (resp.choices[0].message.content or "").strip()
        _log_ai(db, "chatbot", question, answer, settings.OPENAI_TEXT_MODEL, "success")
        return {"answer": answer, "mode": "openai_verified_db", "facts_used": ctx}
    except Exception:
        answer = _deterministic_chatbot_answer(question, ctx)
        _log_ai(db, "chatbot", question, answer, "deterministic-db", "fallback")
        return {"answer": answer, "mode": "deterministic_db_fallback", "facts_used": ctx}


def generate_daily_business_report(db: Session) -> dict:
    settings = get_settings()
    ctx = _build_safe_db_context(db)

    # Detect unusual single-day spikes deterministically
    recent_txs = (
        db.query(Transaction)
        .filter(Transaction.confirmation_status == "confirmed", Transaction.tx_type == "credit")
        .order_by(desc(Transaction.id))
        .limit(50)
        .all()
    )
    unusual = []
    for t in recent_txs:
        if t.customer and Decimal(str(t.customer.credit_limit)) > 0:
            ratio = float(Decimal(str(t.amount)) / Decimal(str(t.customer.credit_limit)))
            if ratio >= 0.45:
                unusual.append(
                    {
                        "tx_id": t.id,
                        "customer": t.customer.full_name,
                        "amount": float(t.amount),
                        "pct_of_limit": round(ratio * 100, 1),
                    }
                )

    report_facts = {
        "date": now_karachi().date().isoformat(),
        "daily_credit": ctx["today_credit"],
        "daily_payments": ctx["today_payments"],
        "outstanding_balance": ctx["total_outstanding_balance"],
        "top_customers": sorted(
            [c for c in ctx["customer_balances"] if c["balance"] > 0],
            key=lambda x: x["balance"],
            reverse=True,
        )[:5],
        "approaching_limits": ctx["near_limit_customers"] + ctx["credit_limit_exceeded_customers"],
        "unusual_activity": unusual[:5],
    }

    suggested_actions = []
    if report_facts["approaching_limits"]:
        suggested_actions.append(
            f"Follow up with {len(report_facts['approaching_limits'])} customer(s) near or over credit limits before issuing more Udhaar."
        )
    if ctx["today_payments"] < ctx["today_credit"]:
        suggested_actions.append("Today's credit exceeded payments received; send polite WhatsApp reminders to top balances.")
    if not suggested_actions:
        suggested_actions.append("Collection ratio is healthy today; continue regular monthly reminder schedule.")

    narrative = (
        f"Daily Summary ({report_facts['date']}): Credit issued Rs. {ctx['today_credit']:,.0f}, "
        f"Payments collected Rs. {ctx['today_payments']:,.0f}. Total Store Outstanding: Rs. {ctx['total_outstanding_balance']:,.0f}."
    )
    mode = "deterministic_report"

    if settings.openai_configured:
        try:
            client = _get_openai_client(settings.OPENAI_API_KEY)
            resp = client.chat.completions.create(
                model=settings.OPENAI_TEXT_MODEL,
                temperature=0.2,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "Write a concise 4-bullet executive daily business report for AL JANNAT Store using ONLY the verified JSON numbers. "
                            "Do not invent any numbers."
                        ),
                    },
                    {"role": "user", "content": json.dumps(report_facts)},
                ],
            )
            narrative = (resp.choices[0].message.content or narrative).strip()
            mode = "openai_executive_report"
        except Exception:
            pass

    _log_ai(db, "daily_report", report_facts["date"], narrative, mode, "success")
    return {
        **report_facts,
        "suggested_actions": suggested_actions,
        "narrative": narrative,
        "mode": mode,
    }
