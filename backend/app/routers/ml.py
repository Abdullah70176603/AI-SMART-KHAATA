from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..services.ml_service import run_ml_analytics

router = APIRouter(prefix="/api/ml", tags=["Machine Learning"])


@router.get("/analytics")
def get_ml_analytics(
    allow_demo_models: bool = Query(
        default=False,
        description="When true, explicitly runs demonstration clustering/anomaly/forecast on combined demo+real data if real data is insufficient.",
    ),
    db: Session = Depends(get_db),
):
    return run_ml_analytics(db, allow_demo_models=allow_demo_models)
