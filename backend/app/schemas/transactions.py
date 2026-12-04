import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

TxnKind = Literal[
    "expense",
    "income",
    "payment_in",
    "payment_out",
    "advance_adjust_in",
    "advance_adjust_out",
    "transfer",
    "refund_out",
    "refund_in",
    "opening_balance",
]
PaymentMethod = Literal["cash", "upi", "bank_transfer", "cheque", "card", "other"]
Paise = int  # integer paise; ₹1 = 100


class AllocationIn(BaseModel):
    target_txn_id: uuid.UUID
    amount_paise: Paise = Field(gt=0)


class TxnIn(BaseModel):
    """Create a transaction. Only `kind` and `amount_paise` are always required; the rest
    is validated per kind at confirmation. Drafts may be incomplete."""

    model_config = ConfigDict(extra="forbid")

    kind: TxnKind
    status: Literal["draft", "confirmed"] = "confirmed"
    txn_date: date | None = None
    due_date: date | None = None
    amount_paise: Paise = Field(gt=0, le=10**13)
    tax_paise: Paise = Field(default=0, ge=0)
    # expense/income only: how much was settled immediately. None = fully settled.
    upfront_paid_paise: Paise | None = Field(default=None, ge=0)
    category_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    client_id: uuid.UUID | None = None
    vendor_id: uuid.UUID | None = None
    money_account_id: uuid.UUID | None = None
    to_money_account_id: uuid.UUID | None = None
    payment_method: PaymentMethod | None = None
    reference: str | None = Field(default=None, max_length=100)
    gstin: str | None = Field(default=None, max_length=15)
    invoice_number: str | None = Field(default=None, max_length=50)
    description: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=5000)
    allocations: list[AllocationIn] = Field(default_factory=list, max_length=200)


class TxnPatch(BaseModel):
    """Edit a draft. (Confirmed transactions are corrected via /correct.)"""

    model_config = ConfigDict(extra="forbid")

    txn_date: date | None = None
    due_date: date | None = None
    amount_paise: Paise | None = Field(default=None, gt=0, le=10**13)
    tax_paise: Paise | None = Field(default=None, ge=0)
    upfront_paid_paise: Paise | None = Field(default=None, ge=0)
    category_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    client_id: uuid.UUID | None = None
    vendor_id: uuid.UUID | None = None
    money_account_id: uuid.UUID | None = None
    to_money_account_id: uuid.UUID | None = None
    payment_method: PaymentMethod | None = None
    reference: str | None = None
    gstin: str | None = None
    invoice_number: str | None = None
    description: str | None = None
    notes: str | None = None
    allocations: list[AllocationIn] | None = None


class ReverseIn(BaseModel):
    reason: str = Field(min_length=2, max_length=500)
    on: date | None = None


class AllocationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    payment_txn_id: uuid.UUID
    target_txn_id: uuid.UUID
    amount_paise: int


class TxnOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    kind: str
    status: str
    txn_date: date
    due_date: date | None
    amount_paise: int
    tax_paise: int
    upfront_paid_paise: int
    category_id: uuid.UUID | None
    event_id: uuid.UUID | None
    client_id: uuid.UUID | None
    vendor_id: uuid.UUID | None
    money_account_id: uuid.UUID | None
    to_money_account_id: uuid.UUID | None
    payment_method: str | None
    reference: str | None
    gstin: str | None
    invoice_number: str | None
    description: str | None
    notes: str | None
    source: str
    journal_entry_id: uuid.UUID | None
    reversal_entry_id: uuid.UUID | None
    reversal_reason: str | None
    corrects_id: uuid.UUID | None
    created_at: datetime
    confirmed_at: datetime | None
    # denormalised for display
    category_name: str | None = None
    event_name: str | None = None
    client_name: str | None = None
    vendor_name: str | None = None
    money_account_name: str | None = None
    to_money_account_name: str | None = None
    settled_paise: int | None = None  # expense/income: paid/received so far
    outstanding_paise: int | None = None  # expense/income: still to pay/receive
    allocations: list[AllocationOut] = []
    possible_duplicates: list[uuid.UUID] = []


class TxnPage(BaseModel):
    items: list[TxnOut]
    total: int
    sum_paise: int
