# AL JANNAT STORE — AI Smart Credit Management System

An AI-powered Khata / Udhaar credit management system built for **AL JANNAT Store** (PKR currency, `Asia/Karachi` timezone) deployed as a unified **React + Vite** frontend and **Pure Node.js (`node:http`) Vercel Serverless** backend backed by **Neon PostgreSQL**.

## Architecture

- **Frontend**: React + Vite + Tailwind CSS (`frontend/`), communicating via relative `/api/*` endpoints.
- **Backend API**: Pure Node.js (`node:http`, `pg`, `openai` only — zero Express, zero Python/FastAPI) exposed locally via [server.js](backend/src/server.js) and on Vercel via catch-all serverless handler [api/[...route].js](api/%5B...route%5D.js).
- **Database**: Neon PostgreSQL (`DATABASE_URL` pooled connection string).
- **Key Features**:
  - **Deterministic Ledger (`backend/src/services/ledgerService.js`)**: Integer paisa accounting (`Outstanding = Confirmed Credit - Confirmed Payments + Adjustments`), reversals, idempotency, 15s duplicate guard, and `audit_logs`.
  - **AI Hub (`backend/src/services/aiService.js`)**: OpenAI STT (Roman Urdu, English, Urdu) with automatic new-customer pending voice sessions, Vision receipt extraction, text parsing, DB-grounded chatbot, and daily executive report.
  - **UltraMsg WhatsApp (`backend/src/services/ultramsgService.js`)**: Opt-in consent enforcement, honest delivery status, webhook verification, rate-limited bulk reminders, and Vercel Cron (`/api/cron/reminders`).
  - **ML Analytics (`backend/src/services/mlService.js`)**: Pure-JS Random Forest risk scoring, K-Means segmentation, Isolation Forest anomalies, Ridge 7-day forecast, and honest `"Insufficient Data"` live thresholds.

## Local Development

1. Copy `.env.example` to `.env` and configure `DATABASE_URL` (Neon pooled PostgreSQL URL), `OPENAI_API_KEY`, and UltraMsg variables.
2. Start backend (`http://127.0.0.1:8000`):
   ```powershell
   cd backend
   npm install
   npm start
   ```
3. Run backend automated tests:
   ```powershell
   cd backend
   npm test
   ```
4. Start frontend (`http://localhost:5173`):
   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

## Vercel Deployment Settings

- **Root Directory**: `.` (repository root)
- **Install Command**: `npm install && npm --prefix frontend install`
- **Build Command**: `npm --prefix frontend run build`
- **Output Directory**: `frontend/dist`
