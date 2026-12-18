from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import Customer, Transaction
from ..schemas import CustomerCreate, CustomerOut, CustomerUpdate, TransactionOut
from ..services.ledger import (
    create_customer,
    serialize_customer,
    serialize_transaction,
    update_customer,
)

router = APIRouter(prefix="/api/customers", tags=["Customers"])


@router.get("", response_model=list[CustomerOut])
def list_customers(
    search: str = Query(default="", description="Search by name or phone"),
    only_outstanding: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    query = db.query(Customer)
    if search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(
            (Customer.full_name.ilike(term))
            | (Customer.phone_number.ilike(term))
            | (Customer.whatsapp_number.ilike(term))
        )
    customers = query.order_by(Customer.id.asc()).all()
    results = [serialize_customer(db, c) for c in customers]
    if only_outstanding:
        results = [c for c in results if c.current_balance > 0]
    return results


@router.post("", response_model=CustomerOut, status_code=201)
def add_customer(payload: CustomerCreate, db: Session = Depends(get_db)):
    customer = create_customer(db, payload)
    return serialize_customer(db, customer)


@router.get("/{customer_id}", response_model=CustomerOut)
def get_customer(customer_id: int, db: Session = Depends(get_db)):
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")
    return serialize_customer(db, customer)


@router.patch("/{customer_id}", response_model=CustomerOut)
def edit_customer(customer_id: int, payload: CustomerUpdate, db: Session = Depends(get_db)):
    customer = update_customer(db, customer_id, payload)
    return serialize_customer(db, customer)


@router.get("/{customer_id}/transactions", response_model=list[TransactionOut])
def get_customer_transactions(
    customer_id: int,
    include_pending: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")
    query = db.query(Transaction).filter(Transaction.customer_id == customer_id)
    if not include_pending:
        query = query.filter(Transaction.confirmation_status == "confirmed")
    txs = query.order_by(Transaction.tx_date.desc(), Transaction.id.desc()).all()
    return [serialize_transaction(db, t) for t in txs]
