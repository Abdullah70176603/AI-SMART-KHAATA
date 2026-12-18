# AL JANNAT STORE — AI Smart Credit Management System

An AI-powered Khata / Udhaar credit management system built for **AL JANNAT Store** (PKR currency, `Asia/Karachi` timezone) with deterministic ledger accounting, OpenAI multimodal AI entry & assistant, UltraMsg WhatsApp automation, and Scikit-learn advisory analytics.

## Key Features

- **Deterministic Financial Ledger (`backend/app/services/ledger.py`)**
  - Balance formula: `Outstanding Balance = Total Confirmed Credit - Total Confirmed Payments + Applicable Adjustments` (with confirmed reversals canceling their referenced transaction without deleting history).
  - Immutable audit logs (`audit_logs`), duplicate-entry protection, and idempotency support.
  - Pre-seeded with **5 labelled demonstration customers** (`is_demo = True`, credit limits Rs. 10,000–40,000).
- **AI Intelligence Studio (`backend/app/services/ai_service.py`)**
  - **Voice Entry**: OpenAI Whisper (`whisper-1`) speech-to-text supporting Urdu, Roman Urdu, and English.
  - **Receipt Recognition**: OpenAI Vision (`gpt-4o-mini`) extracting items, prices, and totals from bill photos.
  - **Text Command Entry**: Natural-language extraction with **mandatory owner confirmation preview** (AI never silently modifies balances).
  - **AI Business Chatbot**: Grounded strictly in safe deterministic backend queries (no arbitrary AI-generated SQL).
  - **Daily Business Report**: Backend-verified metrics with AI executive narrative & suggested actions.
- **UltraMsg WhatsApp Integration (`backend/app/services/ultramsg.py`)**
  - **Primary & only WhatsApp provider**: UltraMsg REST API (`/{ULTRAMSG_INSTANCE_ID}/messages/chat`).
  - Pakistani phone normalization (`+923XXXXXXXXX`), customer opt-in consent enforcement, rate-limited bulk queue, safe retry handling, and APScheduler monthly (1st of month) / optional daily reminders.
  - Honest status tracking (`queued`, `submitted`, `delivered`, `read`, `failed`, `unknown`) with verified webhook updates (`/api/whatsapp/webhook`).
- **Machine Learning Analytics (`backend/app/services/ml_service.py`)**
  - Random Forest credit-risk scoring (using an explicitly labelled synthetic retail dataset cached via `joblib` when live customer count < 25), K-Means segmentation, Isolation Forest anomaly detection, Ridge cash-flow forecasting, and advisory credit limit recommendations.
  - Explicitly displays `"Insufficient Data"` whenever real store records fall below minimum thresholds.

## Setup Instructions

### 1. Environment Variables
Copy `.env.example` to `.env` at the project root and configure your keys (never commit `.env`):

```env
ULTRAMSG_INSTANCE_ID=
ULTRAMSG_TOKEN=
ULTRAMSG_BASE_URL=https://api.ultramsg.com
ULTRAMSG_WEBHOOK_SECRET=

OPENAI_API_KEY=
```

> The core ledger, customer management, dashboard, deterministic text/chatbot fallback, and ML insufficient-data safeguards work even before API keys are added.

### 2. Backend (FastAPI + SQLite)
```powershell
cd backend
.\.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Run backend tests:
```powershell
cd backend
.\.venv\Scripts\pytest.exe -v
```

### 3. Frontend (React + Vite + Tailwind CSS)
```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.
