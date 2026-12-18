from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import Transaction
from ..schemas import ReversalCreate, TransactionCreate, TransactionOut
from ..services.ledger import (
    confirm_pending_transaction,
    record_transaction,
    reject_pending_transaction,
    reverse_transaction,
    serialize_transaction,
)

router = APIRouter(prefix="/api/transactions", tags=["Transactions"])


@router.get("", response_model=list[TransactionOut])
def list_transactions(
    customer_id: Optional[int] = Query(default=None),
    tx_type: Optional[str] = Query(default=None),
    confirmation_status: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    query = db.query(Transaction)
    if customer_id is not None:
        query = query.filter(Transaction.customer_id == customer_id)
    if tx_type:
        query = query.filter(Transaction.tx_type == tx_type)
    if confirmation_status:
        query = query.filter(Transaction.confirmation_status == confirmation_status)
    txs = query.order_by(Transaction.tx_date.desc(), Transaction.id.desc()).limit(limit).all()
    return [serialize_transaction(db, t) for t in txs]


@router.post("", response_model=TransactionOut, status_code=201)
def create_transaction(payload: TransactionCreate, db: Session = Depends(get_db)):
    tx = record_transaction(db, payload)
    wa_status = None
    if payload.send_whatsapp and tx.confirmation_status == "confirmed" and tx.tx_type in ("credit", "payment"):
        try:
            from ..services.ultramsg import trigger_transaction_whatsapp
            wa_log = trigger_transaction_whatsapp(db, tx)
            wa_status = wa_log.status if wa_log else None
        except ImportError:
            wa_status = None
    out = serialize_transaction(db, tx)
    out.whatsapp_status = wa_status
    return out


@router.post("/{tx_id}/confirm", response_model=TransactionOut)
def confirm_transaction(
    tx_id: int,
    payment_method: str = Query(default="cash"),
    send_whatsapp: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    tx = confirm_pending_transaction(db, tx_id, payment_method=payment_method)
    wa_status = None
    if send_whatsapp and tx.tx_type in ("credit", "payment"):
        try:
            from ..services.ultramsg import trigger_transaction_whatsapp
            wa_log = trigger_transaction_whatsapp(db, tx)
            wa_status = wa_log.status if wa_log else None
        except ImportError:
            wa_status = None
    out = serialize_transaction(db, tx)
    out.whatsapp_status = wa_status
    return out


@router.post("/{tx_id}/reject", response_model=TransactionOut)
def reject_transaction(tx_id: int, db: Session = Depends(get_db)):
    tx = reject_pending_transaction(db, tx_id)
    return serialize_transaction(db, tx)


@router.post("/{tx_id}/reverse", response_model=TransactionOut, status_code=201)
def reverse_tx(tx_id: int, payload: ReversalCreate, db: Session = Depends(get_db)):
    tx = reverse_transaction(db, tx_id, reason=payload.reason, idempotency_key=payload.idempotency_key)
    return serialize_transaction(db, tx)
