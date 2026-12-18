from decimal import Decimal
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import Customer
from app.schemas import CustomerCreate, TransactionCreate
from app.services.ledger import (
    compute_customer_totals,
    confirm_pending_transaction,
    create_customer,
    record_transaction,
    reverse_transaction,
    seed_initial_data,
)


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()


def test_shahmeer_balance_formula(db):
    c = create_customer(
        db,
        CustomerCreate(
            full_name="Shahmeer Test",
            phone_number="03001234567",
            credit_limit=Decimal("25000.00"),
            whatsapp_consent=True,
        ),
    )
    record_transaction(db, TransactionCreate(customer_id=c.id, tx_type="credit", amount=Decimal("500"), description="Item 1"))
    record_transaction(db, TransactionCreate(customer_id=c.id, tx_type="credit", amount=Decimal("1000"), description="Item 2"))
    record_transaction(db, TransactionCreate(customer_id=c.id, tx_type="credit", amount=Decimal("1580"), description="Item 3"))
    record_transaction(db, TransactionCreate(customer_id=c.id, tx_type="payment", amount=Decimal("1000"), description="Cash"))

    totals = compute_customer_totals(db, c.id)
    assert totals["total_credit"] == Decimal("3080.00")
    assert totals["total_payments"] == Decimal("1000.00")
    assert totals["current_balance"] == Decimal("2080.00")


def test_pending_ai_transaction_does_not_affect_balance_until_confirmed(db):
    c = create_customer(
        db,
        CustomerCreate(full_name="Ali Test", phone_number="03214567890", credit_limit=Decimal("20000")),
    )
    pending_tx = record_transaction(
        db,
        TransactionCreate(
            customer_id=c.id,
            tx_type="credit",
            amount=Decimal("750"),
            description="Voice draft",
            entry_source="voice",
            confirmation_status="pending",
        ),
    )
    assert compute_customer_totals(db, c.id)["current_balance"] == Decimal("0.00")

    confirm_pending_transaction(db, pending_tx.id)
    assert compute_customer_totals(db, c.id)["current_balance"] == Decimal("750.00")


def test_reversal_preserves_history_and_cancels_amount(db):
    c = create_customer(
        db,
        CustomerCreate(full_name="Ahmed Test", phone_number="03331112233", credit_limit=Decimal("15000")),
    )
    tx1 = record_transaction(
        db, TransactionCreate(customer_id=c.id, tx_type="credit", amount=Decimal("1200"), description="Mistaken entry")
    )
    assert compute_customer_totals(db, c.id)["current_balance"] == Decimal("1200.00")

    reverse_transaction(db, tx1.id, reason="Entered wrong customer")
    totals = compute_customer_totals(db, c.id)
    assert totals["total_credit"] == Decimal("0.00")
    assert totals["current_balance"] == Decimal("0.00")


def test_seed_initial_data_creates_five_demo_customers(db):
    seed_initial_data(db)
    customers = db.query(Customer).all()
    assert len(customers) == 5
    assert all(c.is_demo for c in customers)
    assert all(Decimal("10000") <= c.credit_limit <= Decimal("40000") for c in customers)
    shahmeer = next(c for c in customers if "Shahmeer" in c.full_name)
    assert compute_customer_totals(db, shahmeer.id)["current_balance"] == Decimal("2080.00")
