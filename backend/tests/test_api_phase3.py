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
            files={"file": ("v.webm", b"RIFF0000", "audio/webm")},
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
            files={"file": ("v.webm", b"RIFF0000", "audio/webm")},
            data={"output_language": "english"},
        )
        assert r_en.status_code == 200
        assert r_en.json()["output_language"] == "english"
        assert r_en.json()["mode"] == "stt_fast_local_extract"

        r_ur = c.post(
            "/api/ai/parse-voice",
            files={"file": ("v.webm", b"RIFF0000", "audio/webm")},
            data={"output_language": "urdu"},
        )
        assert r_ur.status_code == 200
        assert r_ur.json()["output_language"] == "urdu"
        assert r_ur.json()["matched_customer"]["full_name"] == "Aqib"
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
