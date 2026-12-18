from datetime import datetime, date
from decimal import Decimal
from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base
from .config import get_settings


def now_karachi() -> datetime:
    return datetime.now(get_settings().tz).replace(tzinfo=None)


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    phone_number: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    whatsapp_number: Mapped[str] = mapped_column(String(32), nullable=False)
    address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    credit_limit: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=Decimal("20000.00"))
    whatsapp_consent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reminder_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi, onupdate=now_karachi)

    transactions: Mapped[list["Transaction"]] = relationship(
        "Transaction", back_populates="customer", cascade="all, delete-orphan"
    )
    payments: Mapped[list["Payment"]] = relationship(
        "Payment", back_populates="customer", cascade="all, delete-orphan"
    )
    message_logs: Mapped[list["MessageLog"]] = relationship(
        "MessageLog", back_populates="customer", cascade="all, delete-orphan"
    )


class Transaction(Base):
    __tablename__ = "transactions"
    __table_args__ = (
        UniqueConstraint("idempotency_key", name="uq_transactions_idempotency_key"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(Integer, ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False, index=True)
    # credit | payment | adjustment | reversal
    tx_type: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    # Signed only for adjustments if negative; credit/payment/reversal store positive magnitude
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    description: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    tx_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    tx_time: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)
    # voice | image | text | manual
    entry_source: Mapped[str] = mapped_column(String(20), nullable=False, default="manual")
    # pending | confirmed | rejected
    confirmation_status: Mapped[str] = mapped_column(String(20), nullable=False, default="confirmed", index=True)
    reference_tx_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("transactions.id"), nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(120), nullable=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    customer: Mapped["Customer"] = relationship("Customer", back_populates="transactions")
    reference_tx: Mapped["Transaction | None"] = relationship("Transaction", remote_side=[id])
    payment_record: Mapped["Payment | None"] = relationship("Payment", back_populates="transaction", uselist=False)


class Payment(Base):
    __tablename__ = "payments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(Integer, ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False, index=True)
    transaction_id: Mapped[int] = mapped_column(Integer, ForeignKey("transactions.id", ondelete="RESTRICT"), nullable=False, unique=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(40), nullable=False, default="cash")
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)

    customer: Mapped["Customer"] = relationship("Customer", back_populates="payments")
    transaction: Mapped["Transaction"] = relationship("Transaction", back_populates="payment_record")


class MessageLog(Base):
    __tablename__ = "message_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(Integer, ForeignKey("customers.id", ondelete="CASCADE"), nullable=False, index=True)
    transaction_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("transactions.id", ondelete="SET NULL"), nullable=True)
    channel: Mapped[str] = mapped_column(String(30), nullable=False, default="ultramsg")
    # new_credit | payment_confirmation | final_payment | monthly_reminder | daily_reminder | manual_reminder
    message_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    recipient_phone: Mapped[str] = mapped_column(String(32), nullable=False)
    message_body: Mapped[str] = mapped_column(Text, nullable=False)
    provider_message_id: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    # queued | submitted | delivered | read | failed | unknown
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued", index=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    dedup_key: Mapped[str | None] = mapped_column(String(140), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi, onupdate=now_karachi)

    customer: Mapped["Customer"] = relationship("Customer", back_populates="message_logs")


class NotificationSetting(Base):
    __tablename__ = "notification_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    pause_all_automated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    monthly_reminder_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    monthly_reminder_day: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    daily_reminder_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    rate_limit_seconds: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False, default=Decimal("1.50"))
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi, onupdate=now_karachi)


class AIActivityLog(Base):
    __tablename__ = "ai_activity_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    feature: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    input_summary: Mapped[str] = mapped_column(Text, nullable=False)
    output_summary: Mapped[str] = mapped_column(Text, nullable=False)
    model_used: Mapped[str] = mapped_column(String(80), nullable=False, default="none")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="success")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    entity_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    action: Mapped[str] = mapped_column(String(60), nullable=False)
    actor: Mapped[str] = mapped_column(String(60), nullable=False, default="shopkeeper")
    details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)


class PendingVoiceSession(Base):
    __tablename__ = "pending_voice_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    session_token: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    transcript: Mapped[str] = mapped_column(Text, nullable=False, default="")
    output_language: Mapped[str] = mapped_column(String(24), nullable=False, default="roman_urdu")
    customer_name: Mapped[str] = mapped_column(String(120), nullable=False)
    tx_type: Mapped[str] = mapped_column(String(20), nullable=False, default="credit")
    amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    description: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    # awaiting_phone | ready_for_confirmation | completed | cancelled
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="awaiting_phone", index=True)
    created_customer_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("customers.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_karachi)
