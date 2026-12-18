from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import get_settings
from .database import Base, SessionLocal, engine
from .routers import ai, customers, dashboard, ml, transactions, whatsapp
from .services.ledger import seed_initial_data


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_initial_data(db)
    finally:
        db.close()

    # Start scheduler if available (Phase 2)
    scheduler_started = False
    try:
        from .services.scheduler import start_scheduler, stop_scheduler
        start_scheduler()
        scheduler_started = True
    except ImportError:
        pass

    yield

    if scheduler_started:
        try:
            from .services.scheduler import stop_scheduler
            stop_scheduler()
        except ImportError:
            pass


settings = get_settings()

app = FastAPI(
    title="AL JANNAT STORE — AI Smart Credit Management System",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(dashboard.router)
app.include_router(customers.router)
app.include_router(transactions.router)
app.include_router(whatsapp.router)
app.include_router(ai.router)
app.include_router(ml.router)


@app.get("/api/health")
def health_check():
    s = get_settings()
    return {
        "status": "ok",
        "brand": "AL JANNAT STORE",
        "timezone": s.APP_TIMEZONE,
        "currency": "PKR (Rs.)",
        "openai_configured": s.openai_configured,
        "ultramsg_configured": s.ultramsg_configured,
    }
