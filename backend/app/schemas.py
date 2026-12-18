from datetime import date, datetime
from decimal import Decimal
from typing import Literal, Optional
from pydantic import BaseModel, Field, field_validator


TxType = Literal["credit", "payment", "adjustment", "reversal"]
EntrySource = Literal["voice", "image", "text", "manual"]
ConfirmStatus = Literal["pending", "confirmed", "rejected"]


class CustomerBase(BaseModel):
    full_name: str = Field(..., min_length=1, max_length=120)
    phone_number: str = Field(..., min_length=7, max_length=32)
    whatsapp_number: Optional[str] = Field(default=None, max_length=32)
    address: Optional[str] = Field(default=None, max_length=255)
    credit_limit: Decimal = Field(default=Decimal("20000.00"), gt=0, le=Decimal("10000000.00"))
    whatsapp_consent: bool = False
    reminder_enabled: bool = True

    @field_validator("full_name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = " ".join(v.strip().split())
        if not cleaned:
            raise ValueError("Customer name cannot be empty.")
        return cleaned


class CustomerCreate(CustomerBase):
    is_demo: bool = False


class CustomerUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    phone_number: Optional[str] = Field(default=None, min_length=7, max_length=32)
    whatsapp_number: Optional[str] = Field(default=None, max_length=32)
    address: Optional[str] = Field(default=None, max_length=255)
    credit_limit: Optional[Decimal] = Field(default=None, gt=0, le=Decimal("10000000.00"))
    whatsapp_consent: Optional[bool] = None
    reminder_enabled: Optional[bool] = None

    @field_validator("full_name")
    @classmethod
    def clean_optional_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = " ".join(v.strip().split())
        if not cleaned:
            raise ValueError("Customer name cannot be empty.")
        return cleaned


class CustomerOut(BaseModel):
    id: int
    full_name: str
    phone_number: str
    whatsapp_number: str
    address: Optional[str]
    credit_limit: float
    current_balance: float
    total_credit: float
    total_payments: float
    total_adjustments: float
    utilization_pct: float
    near_limit: bool
    over_limit: bool
    whatsapp_consent: bool
    reminder_enabled: bool
    is_demo: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class TransactionCreate(BaseModel):
    customer_id: int
    tx_type: TxType
    amount: Decimal = Field(..., max_digits=12, decimal_places=2)
    description: str = Field(default="", max_length=500)
    tx_date: Optional[date] = None
    tx_time: Optional[str] = Field(default=None, max_length=16)
    entry_source: EntrySource = "manual"
    confirmation_status: ConfirmStatus = "confirmed"
    reference_tx_id: Optional[int] = None
    payment_method: str = Field(default="cash", max_length=40)
    idempotency_key: Optional[str] = Field(default=None, max_length=120)
    allow_duplicate: bool = False
    is_demo: bool = False
    send_whatsapp: bool = True

    @field_validator("amount")
    @classmethod
    def validate_amount(cls, v: Decimal, info) -> Decimal:
        tx_type = info.data.get("tx_type")
        if tx_type in ("credit", "payment", "reversal") and v <= 0:
            raise ValueError("Amount must be greater than zero.")
        if tx_type == "adjustment" and v == 0:
            raise ValueError("Adjustment amount cannot be zero.")
        if abs(v) > Decimal("10000000.00"):
            raise ValueError("Amount exceeds maximum allowed limit.")
        return v.quantize(Decimal("0.01"))


class ReversalCreate(BaseModel):
    reason: str = Field(..., min_length=3, max_length=300)
    idempotency_key: Optional[str] = Field(default=None, max_length=120)


class TransactionOut(BaseModel):
    id: int
    customer_id: int
    customer_name: str
    tx_type: str
    amount: float
    description: str
    tx_date: date
    tx_time: str
    created_at: datetime
    entry_source: str
    confirmation_status: str
    reference_tx_id: Optional[int]
    is_demo: bool
    reversed_by_tx_id: Optional[int] = None
    whatsapp_status: Optional[str] = None

    model_config = {"from_attributes": True}


class DashboardSummary(BaseModel):
    total_customers: int
    total_outstanding_credit: float
    today_credit: float
    today_payments: float
    monthly_credit: float
    monthly_payments: float
    customers_near_limit_count: int
    customers_over_limit_count: int
    recent_transactions: list[TransactionOut]
    top_outstanding_customers: list[CustomerOut]
    customers_near_limit: list[CustomerOut]
    daily_chart: list[dict]
    whatsapp_summary: dict
    has_demo_data: bool
