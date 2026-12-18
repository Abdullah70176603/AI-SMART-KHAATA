from decimal import Decimal
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import get_settings
from app.database import Base, get_db
from app.main import app
from app.models import Customer, MessageLog
from app.services.ledger import seed_initial_data
from app.services.ultramsg import build_message_text, get_ultramsg_instance_base_url, normalize_pakistani_phone


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    db = TestingSession()
    seed_initial_data(db)
    db.close()

    with TestClient(app) as c:
        yield c, TestingSession

    app.dependency_overrides.clear()


def test_health_and_dashboard_summary(client):
    c, _ = client
    h = c.get("/api/health")
    assert h.status_code == 200
    assert h.json()["brand"] == "AL JANNAT STORE"

    dash = c.get("/api/dashboard/summary")
    assert dash.status_code == 200
    data = dash.json()
    assert data["total_customers"] == 5
    assert data["has_demo_data"] is True
    assert len(data["daily_chart"]) == 7


def test_phone_normalization_and_templates():
    assert normalize_pakistani_phone("0300-1234567") == "+923001234567"
    assert normalize_pakistani_phone("923214567890") == "+923214567890"
    dummy = Customer(full_name="Shahmeer Khan", phone_number="+923001234567", whatsapp_number="+923001234567")

    credit_msg = build_message_text("new_credit", dummy, Decimal("3080"), Decimal("1580"))
    assert "Rs. 1,580" in credit_msg
    assert "Rs. 3,080" in credit_msg
    assert "AL JANNAT Store" in credit_msg

    pay_msg = build_message_text("payment_confirmation", dummy, Decimal("2080"), Decimal("1000"))
    assert "Rs. 1,000" in pay_msg
    assert "Rs. 2,080" in pay_msg


def test_ultramsg_base_url_does_not_duplicate_instance(monkeypatch):
    monkeypatch.setenv("ULTRAMSG_INSTANCE_ID", "instance198832")
    monkeypatch.setenv("ULTRAMSG_BASE_URL", "https://api.ultramsg.com/instance198832/")
    get_settings.cache_clear()
    try:
        assert get_ultramsg_instance_base_url() == "https://api.ultramsg.com/instance198832"
        monkeypatch.setenv("ULTRAMSG_BASE_URL", "https://api.ultramsg.com")
        get_settings.cache_clear()
        assert get_ultramsg_instance_base_url() == "https://api.ultramsg.com/instance198832"
    finally:
        get_settings.cache_clear()


def test_ultramsg_honest_status_and_webhook(client, monkeypatch):
    c, SessionLocal = client
    # Temporarily configure UltraMsg settings
    monkeypatch.setenv("ULTRAMSG_INSTANCE_ID", "instance999")
    monkeypatch.setenv("ULTRAMSG_TOKEN", "secret_token")
    monkeypatch.setenv("ULTRAMSG_WEBHOOK_SECRET", "hook_sec")
    get_settings.cache_clear()

    class MockResp:
        status_code = 200
        text = '{"sent":"true","id":"um_msg_101"}'

        def json(self):
            return {"sent": "true", "id": "um_msg_101"}

    orig_post = httpx.Client.post

    def fake_post(self, url, *args, **kwargs):
        if "api.ultramsg.com" in str(url):
            return MockResp()
        return orig_post(self, url, *args, **kwargs)

    monkeypatch.setattr(httpx.Client, "post", fake_post)

    try:
        # Send manual reminder for customer #1 (Shahmeer, opted-in)
        r = c.post("/api/whatsapp/send-reminder", json={"customer_id": 1})
        assert r.status_code == 200
        body = r.json()
        # Must NEVER falsely mark delivered upon HTTP 200 submit
        assert body["status"] == "submitted"
        assert body["provider_message_id"] == "um_msg_101"

        # Invalid webhook secret rejected
        bad_wh = c.post("/api/whatsapp/webhook?secret=wrong", json={"id": "um_msg_101", "ack": 2})
        assert bad_wh.status_code == 403

        # Valid webhook updates status to delivered
        ok_wh = c.post("/api/whatsapp/webhook?secret=hook_sec", json={"id": "um_msg_101", "ack": 2})
        assert ok_wh.status_code == 200
        assert ok_wh.json()["status"] == "delivered"

        # Consent enforcement: customer #4 (Bilal) has whatsapp_consent=False
        no_consent = c.post("/api/whatsapp/send-reminder", json={"customer_id": 4})
        assert no_consent.status_code == 400
    finally:
        get_settings.cache_clear()


def test_ai_text_and_chatbot_deterministic(client):
    c, _ = client
    p = c.post("/api/ai/parse-text", json={"command": "Shahmeer ka 500 ka udhaar add karo"})
    assert p.status_code == 200
    parsed = p.json()
    assert parsed["tx_type"] == "credit"
    assert parsed["amount"] == 500.0
    assert parsed["requires_confirmation"] is True
    assert parsed["matched_customer"]["full_name"] == "Shahmeer"

    chat = c.post("/api/ai/chatbot", json={"question": "Shahmeer ka balance kitna hai?"})
    assert chat.status_code == 200
    ans = chat.json()["answer"]
    assert "2,080" in ans or "2080" in ans


def test_voice_fast_path_and_language_selection(client, monkeypatch):
    c, _ = client
    from app.services import ai_service

    class FakeTrans:
        def __init__(self, text):
            self.text = text

    class FakeAudio:
        class transcriptions:
            @staticmethod
            def create(**kwargs):
                lang = kwargs.get("language")
                if lang == "en":
                    return FakeTrans("Add 500 rupees credit to Aqib account")
                if lang == "ur":
                    return FakeTrans("عاقب کے اکاؤنٹ میں 500 روپے کا ادھار شامل کر دو")
                return FakeTrans("Aqib ke account mein 500 rupay ka udhaar add kar do")

    class FakeClient:
        audio = FakeAudio()

        class chat:
            class completions:
                @staticmethod
                def create(**kwargs):
                    class Msg:
                        content = '{"intent":"transaction_draft","tx_type":"credit","customer_name":"Aqib","amount":500,"description":"Credit entry","formatted_transcript":"عاقب کے اکاؤنٹ میں 500 روپے کا ادھار شامل کر دو"}'
                    class Choice:
                        message = Msg()
                    class Resp:
                        choices = [Choice()]
                    return Resp()

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-dummy")
    get_settings.cache_clear()
    monkeypatch.setattr(ai_service, "_get_openai_client", lambda _k: FakeClient())
    try:
        r_roman = c.post(
            "/api/ai/parse-voice",
            files={"file": ("v.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "roman_urdu"},
        )
        assert r_roman.status_code == 200
        d1 = r_roman.json()
        assert d1["output_language"] == "roman_urdu"
        assert d1["mode"] == "stt_fast_local_extract"
        assert d1["matched_customer"]["full_name"] == "Aqib"
        assert d1["amount"] == 500.0

        r_en = c.post(
            "/api/ai/parse-voice",
            files={"file": ("v.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "english"},
        )
        assert r_en.status_code == 200
        assert r_en.json()["output_language"] == "english"
        assert r_en.json()["mode"] == "stt_fast_local_extract"

        r_ur = c.post(
            "/api/ai/parse-voice",
            files={"file": ("v.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "urdu"},
        )
        assert r_ur.status_code == 200
        assert r_ur.json()["output_language"] == "urdu"
        assert r_ur.json()["matched_customer"]["full_name"] == "Aqib"

        # Fast single-call transcribe-voice endpoint with all 3 voice prompt examples
        r_tv = c.post(
            "/api/ai/transcribe-voice",
            files={"file": ("v.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "roman_urdu"},
        )
        assert r_tv.status_code == 200
        tv_data = r_tv.json()
        assert tv_data["needs_llm_extraction"] is False
        assert tv_data["draft"]["matched_customer"]["full_name"] == "Aqib"
        assert tv_data["draft"]["amount"] == 500.0
    finally:
        get_settings.cache_clear()


def test_customer_names_english_urdu_and_shared_names(client):
    c, _ = client
    # Empty/whitespace name rejected
    empty_res = c.post("/api/customers", json={"full_name": "   ", "phone_number": "03009998877"})
    assert empty_res.status_code == 422

    # English name with spaces & punctuation
    eng = c.post("/api/customers", json={"full_name": "M. Ali-Khan Jr.", "phone_number": "03009998877"})
    assert eng.status_code == 201
    assert eng.json()["full_name"] == "M. Ali-Khan Jr."

    # Urdu name
    urdu = c.post("/api/customers", json={"full_name": "محمد ساجد", "phone_number": "03119998877"})
    assert urdu.status_code == 201
    assert urdu.json()["full_name"] == "محمد ساجد"

    # Two different customers sharing the same name (different phones) allowed
    same_name = c.post("/api/customers", json={"full_name": "Shahmeer", "phone_number": "03229998877"})
    assert same_name.status_code == 201
    assert same_name.json()["full_name"] == "Shahmeer"


def test_voice_examples_local_extraction(client):
    c, _ = client
    from app.services.ai_service import _rule_parse_command
    from sqlalchemy.orm import Session

    # Verify the 3 prompt voice examples parse cleanly via fast local extraction
    _, SessionLocal = client
    db: Session = SessionLocal()
    try:
        ex1 = _rule_parse_command(db, "Shahmeer ke account mein 500 rupay ka udhaar add karo.")
        assert ex1["intent"] == "transaction_draft"
        assert ex1["tx_type"] == "credit"
        assert ex1["amount"] == 500.0
        assert ex1["matched_customer"]["full_name"] == "Shahmeer"

        ex2 = _rule_parse_command(db, "Ali ne 1000 rupay payment kar di.")
        assert ex2["intent"] == "transaction_draft"
        assert ex2["tx_type"] == "payment"
        assert ex2["amount"] == 1000.0
        assert ex2["customer_name_detected"] == "Ali"

        ex3 = _rule_parse_command(db, "Ahmed ka balance batao.")
        assert ex3["intent"] == "balance_query"
        assert ex3["customer_name_detected"] == "Ahmed"

        # Similar name ("Amir" vs existing "Ammar") MUST NOT merge two different people
        ex4 = _rule_parse_command(db, "Amir ke account mein 500 rupay udhaar add karo.")
        assert ex4["matched_customer"] is None
        assert ex4["customer_name_detected"] == "Amir"
        assert ex4["amount"] == 500.0
    finally:
        db.close()


def test_automatic_voice_new_customer_workflow(client, monkeypatch):
    c, _ = client
    from app.services import ai_service

    class FakeTrans:
        def __init__(self, text):
            self.text = text

    def fake_create(**kwargs):
        return FakeTrans("Shuja ke account mein 1500 rupay udhaar add kar do.")

    class FakeAudio:
        class transcriptions:
            create = staticmethod(fake_create)

    class FakeClient:
        audio = FakeAudio()

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-dummy")
    get_settings.cache_clear()
    monkeypatch.setattr(ai_service, "_get_openai_client", lambda _k: FakeClient())
    try:
        # Step 1: Voice mentions new customer Shuja
        r1 = c.post(
            "/api/ai/transcribe-voice",
            files={"file": ("v.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "roman_urdu"},
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["needs_llm_extraction"] is False
        draft = d1["draft"]
        assert draft["new_customer_required"] is True
        assert draft["customer_name_detected"] == "Shuja"
        assert draft["amount"] == 1500.0
        assert draft["tx_type"] == "credit"
        assert "New customer detected: Shuja" in draft["prompt_message"]
        token = draft["pending_session_token"]

        # Shuja does NOT exist yet before phone is provided
        names_before = [x["full_name"] for x in c.get("/api/customers").json()]
        assert "Shuja" not in names_before

        # Step 2: Provide ONLY mobile number
        r2 = c.post(
            f"/api/ai/voice-pending/{token}/complete-customer",
            json={"phone_number": "03001234567"},
        )
        assert r2.status_code == 200
        resumed = r2.json()
        assert resumed["customer"]["full_name"] == "Shuja"
        assert resumed["customer"]["phone_number"] == "+923001234567"
        assert resumed["tx_type"] == "credit"
        assert resumed["amount"] == 1500.0
        # Balance must STILL be 0 until owner confirms
        assert resumed["customer"]["current_balance"] == 0.0

        # Idempotent retry must NOT create duplicate customer
        r2_retry = c.post(
            f"/api/ai/voice-pending/{token}/complete-customer",
            json={"phone_number": "03001234567"},
        )
        assert r2_retry.status_code == 200
        assert r2_retry.json()["customer"]["id"] == resumed["customer"]["id"]

        # Step 3: Owner confirms -> balance updates to Rs. 1,500
        tx_res = c.post(
            "/api/transactions",
            json={
                "customer_id": resumed["customer"]["id"],
                "tx_type": resumed["tx_type"],
                "amount": resumed["amount"],
                "description": resumed["description"],
                "entry_source": "voice",
                "confirmation_status": "confirmed",
                "send_whatsapp": False,
            },
        )
        assert tx_res.status_code == 201
        c.post(f"/api/ai/voice-pending/{token}/mark-completed")
        shuja = c.get(f"/api/customers/{resumed['customer']['id']}").json()
        assert shuja["current_balance"] == 1500.0

        # Step 4: Existing customer ("Shuja" now exists) does NOT prompt for phone again
        r_existing = c.post(
            "/api/ai/transcribe-voice",
            files={"file": ("v_exist.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "roman_urdu"},
        )
        assert r_existing.status_code == 200
        assert r_existing.json()["draft"]["new_customer_required"] is False
        assert r_existing.json()["draft"]["matched_customer"]["full_name"] == "Shuja"

        # Step 5: Cancel flow on a new customer ("Zain") discards safely without creating customer
        def fake_zain(**kwargs):
            return FakeTrans("Zain ke account mein 900 rupay udhaar add kar do.")

        monkeypatch.setattr(FakeAudio.transcriptions, "create", staticmethod(fake_zain))
        r_new = c.post(
            "/api/ai/transcribe-voice",
            files={"file": ("v2.webm", b"RIFF" + b"0" * 200, "audio/webm")},
            data={"output_language": "roman_urdu"},
        )
        tok2 = r_new.json()["draft"]["pending_session_token"]
        assert tok2 is not None
        cancel_res = c.post(f"/api/ai/voice-pending/{tok2}/cancel")
        assert cancel_res.status_code == 200
        assert cancel_res.json()["status"] == "cancelled"
        names_after_cancel = [x["full_name"] for x in c.get("/api/customers").json()]
        assert "Zain" not in names_after_cancel
        after_cancel = c.post(
            f"/api/ai/voice-pending/{tok2}/complete-customer",
            json={"phone_number": "03009991122"},
        )
        assert after_cancel.status_code == 400
    finally:
        get_settings.cache_clear()


def test_ml_insufficient_data_honesty_and_demo_mode(client):
    c, _ = client
    # With only 5 demo customers and 0 real customers, clustering/anomaly/forecast must say Insufficient Data
    r_live = c.get("/api/ml/analytics?allow_demo_models=false")
    assert r_live.status_code == 200
    ml_live = r_live.json()
    assert ml_live["segmentation"]["status"] == "Insufficient Data"
    assert ml_live["anomaly_detection"]["status"] == "Insufficient Data"
    assert ml_live["cash_flow_forecast"]["status"] == "Insufficient Data"
    assert len(ml_live["customer_assessments"]) == 5

    # Demo mode explicitly labels demonstration mode
    r_demo = c.get("/api/ml/analytics?allow_demo_models=true")
    assert r_demo.status_code == 200
    assert r_demo.json()["data_readiness"]["allow_demo_models"] is True
