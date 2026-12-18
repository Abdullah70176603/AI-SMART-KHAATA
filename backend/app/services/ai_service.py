import base64
import json
import re
import time
from decimal import Decimal
from functools import lru_cache
from typing import Optional
import httpx
from fastapi import HTTPException
from openai import OpenAI
from sqlalchemy import desc
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import AIActivityLog, Customer, Transaction, now_karachi
from .ledger import compute_customer_totals, get_dashboard_metrics, serialize_customer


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
    if not name_hint:
        return None
    hint = name_hint.strip().lower()
    customers = db.query(Customer).all()
    # Exact or prefix / token match
    for c in customers:
        full = c.full_name.lower()
        if full == hint or hint in full or any(part == hint for part in full.split()):
            totals = compute_customer_totals(db, c.id)
            return {
                "id": c.id,
                "full_name": c.full_name,
                "current_balance": float(totals["current_balance"]),
                "credit_limit": float(c.credit_limit),
            }
    return None


def _rule_parse_command(db: Session, text: str) -> dict:
    """Deterministic Roman Urdu / English fallback parser when OpenAI is unconfigured."""
    raw = text.strip()
    lower = raw.lower()
    amount_match = re.search(r"(?:rs\.?|pkr|rupay|rupees)?\s*([\d,]+(?:\.\d{1,2})?)", lower)
    amount = float(amount_match.group(1).replace(",", "")) if amount_match else None

    customers = db.query(Customer).all()
    matched = None
    for c in customers:
        tokens = [t.lower() for t in c.full_name.split() if len(t) >= 3]
        if c.full_name.lower() in lower or any(re.search(rf"\b{re.escape(t)}\b", lower) for t in tokens):
            totals = compute_customer_totals(db, c.id)
            matched = {
                "id": c.id,
                "full_name": c.full_name,
                "current_balance": float(totals["current_balance"]),
                "credit_limit": float(c.credit_limit),
            }
            break

    is_balance_query = any(w in lower for w in ("balance", "batao", "kitna", "hisaab", "total")) and not any(
        w in lower for w in ("add", "karo", "kar do", "diya", "diye", "payment", "udhaar", "udhar")
    )
    if any(w in lower for w in ("balance", "batao", "kitna")) and amount is None:
        is_balance_query = True

    if is_balance_query:
        return {
            "intent": "balance_query",
            "tx_type": None,
            "amount": None,
            "customer_name_detected": matched["full_name"] if matched else None,
            "matched_customer": matched,
            "description": raw,
            "requires_confirmation": False,
            "mode": "offline_rule_fallback",
        }

    is_payment = any(
        w in lower
        for w in ("payment", "pay", "paid", "diye", "diya", "wapas", "jama", "receive", "clear", "di hain", "kar di")
    )
    tx_type = "payment" if is_payment else "credit"

    return {
        "intent": "transaction_draft",
        "tx_type": tx_type,
        "amount": amount,
        "customer_name_detected": matched["full_name"] if matched else None,
        "matched_customer": matched,
        "description": raw,
        "requires_confirmation": True,
        "mode": "offline_rule_fallback",
    }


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
        matched = _match_customer(db, data.get("customer_name"))
        result = {
            "intent": data.get("intent", "transaction_draft"),
            "tx_type": data.get("tx_type"),
            "amount": float(data["amount"]) if data.get("amount") is not None else None,
            "customer_name_detected": data.get("customer_name"),
            "matched_customer": matched,
            "description": data.get("description") or text,
            "formatted_transcript": data.get("formatted_transcript") or text,
            "requires_confirmation": data.get("intent") != "balance_query",
            "mode": "openai",
        }
        _log_ai(db, source, text, json.dumps(result), settings.OPENAI_TEXT_MODEL, "success")
        return result
    except Exception as exc:
        parsed = _rule_parse_command(db, text)
        parsed["openai_fallback_reason"] = str(exc)[:200]
        _log_ai(db, source, text, json.dumps(parsed), "rule-fallback", "fallback")
        return parsed


def transcribe_and_extract_voice(
    db: Session,
    audio_bytes: bytes,
    filename: str,
    output_language: str = "roman_urdu",
) -> dict:
    settings = get_settings()
    if not settings.openai_configured:
        raise HTTPException(
            status_code=503,
            detail="OPENAI_API_KEY is not configured in .env. Please add your OpenAI key to use voice transcription.",
        )

    t_start = time.perf_counter()
    client = _get_openai_client(settings.OPENAI_API_KEY)
    customer_names = [c.full_name for c in db.query(Customer).all()]
    names_hint = ", ".join(customer_names)

    lang_mode = (output_language or "roman_urdu").lower()
    stt_kwargs: dict = {
        "model": settings.OPENAI_STT_MODEL,
        "file": (filename or "voice.webm", audio_bytes),
    }

    if lang_mode == "english":
        stt_kwargs["language"] = "en"
        stt_kwargs["prompt"] = (
            f"AL JANNAT Store credit ledger command in English. Customers: {names_hint}. "
            "Example: Add 500 rupees credit to Shahmeer account."
        )
    elif lang_mode == "urdu":
        stt_kwargs["language"] = "ur"
        stt_kwargs["prompt"] = (
            f"الجنت اسٹور کھاتہ کمانڈ۔ کسٹمرز: {names_hint}۔ "
            "مثال: شاہ میر کے اکاؤنٹ میں 500 روپے کا ادھار شامل کر دو۔"
        )
    else:
        lang_mode = "roman_urdu"
        stt_kwargs["prompt"] = (
            f"Transcribe Pakistani speech strictly in Roman Urdu using English alphabet letters only. "
            f"Known customers: {names_hint}. "
            "Example: Shahmeer ke account mein 500 rupay ka udhaar add kar do."
        )

    try:
        try:
            transcription = client.audio.transcriptions.create(**stt_kwargs)
        except Exception:
            # Fallback to whisper-1 if configured STT model fails on specific audio codec
            stt_kwargs["model"] = "whisper-1"
            transcription = client.audio.transcriptions.create(**stt_kwargs)
        transcript = (transcription.text or "").strip()
    except Exception as exc:
        _log_ai(db, "voice", filename or "audio", str(exc), settings.OPENAI_STT_MODEL, "failed")
        raise HTTPException(status_code=502, detail=f"Speech-to-text failed: {str(exc)[:250]}")

    has_urdu_script = bool(re.search(r"[\u0600-\u06FF]", transcript))

    # Fast local path: skip 2nd OpenAI round-trip when script already matches & customer/amount parsed cleanly
    if transcript and not (lang_mode in ("roman_urdu", "english") and has_urdu_script) and lang_mode != "urdu":
        fast = _rule_parse_command(db, transcript)
        if fast["matched_customer"] is not None and (fast["amount"] is not None or fast["intent"] == "balance_query"):
            fast["transcript"] = transcript
            fast["output_language"] = lang_mode
            fast["latency_ms"] = int((time.perf_counter() - t_start) * 1000)
            fast["mode"] = "stt_fast_local_extract"
            _log_ai(db, "voice", transcript, json.dumps(fast), settings.OPENAI_STT_MODEL, "success")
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
