import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

DocKind = Literal["quotation", "work_order"]
DocStatus = Literal["draft", "sent", "accepted", "rejected"]
MAX_PAISE = 10**11  # ₹100 crore per line: far beyond any real event line


class DocLineIn(BaseModel):
    description: str = Field(min_length=1, max_length=300)
    category: str | None = Field(default=None, max_length=100)
    quantity: Decimal = Field(
        default=Decimal(1), gt=0, le=1_000_000, max_digits=12, decimal_places=3
    )
    rate_paise: int = Field(ge=0, le=MAX_PAISE)
    gst_rate_bp: int = Field(default=0, ge=0, le=2800)
    # Work sheet columns (optional everywhere): the booking a line belongs to, and its days.
    line_date: date | None = None
    bill_no: str | None = Field(default=None, max_length=60)
    venue: str | None = Field(default=None, max_length=300)
    details: str | None = Field(default=None, max_length=300)
    days: Decimal = Field(default=Decimal(1), gt=0, le=366, max_digits=8, decimal_places=2)

    @field_validator("description", "category", "bill_no", "venue", "details")
    @classmethod
    def _strip(cls, v: str | None) -> str | None:
        return v.strip() or None if isinstance(v, str) else v

    @model_validator(mode="after")
    def _description_present(self) -> "DocLineIn":
        if not self.description:
            raise ValueError("Each line needs a description")
        return self


class DocIn(BaseModel):
    kind: DocKind
    client_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    doc_date: date | None = None
    valid_until: date | None = None
    title: str | None = Field(default=None, max_length=200)
    venue: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=4000)
    terms: str | None = Field(default=None, max_length=4000)
    lines: list[DocLineIn] = Field(min_length=1, max_length=200)


class DocPatch(BaseModel):
    client_id: uuid.UUID | None = None
    clear_client: bool = False
    event_id: uuid.UUID | None = None
    clear_event: bool = False
    doc_date: date | None = None
    valid_until: date | None = None
    clear_valid_until: bool = False
    title: str | None = Field(default=None, max_length=200)
    venue: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=4000)
    terms: str | None = Field(default=None, max_length=4000)
    lines: list[DocLineIn] | None = Field(default=None, min_length=1, max_length=200)


class DocStatusIn(BaseModel):
    status: DocStatus
    # Quotations only: accepted → event contract value = quotation total (and confirm the event);
    # sent → move an enquiry/discussion event to "quotation sent".
    apply_to_event: bool = False


class DocDuplicateIn(BaseModel):
    kind: DocKind | None = None


class DocLineOut(BaseModel):
    id: uuid.UUID
    line_no: int
    description: str
    category: str | None
    quantity: float
    rate_paise: int
    amount_paise: int
    gst_rate_bp: int
    tax_paise: int
    line_date: date | None = None
    bill_no: str | None = None
    venue: str | None = None
    details: str | None = None
    days: float = 1


class DocSummary(BaseModel):
    id: uuid.UUID
    kind: DocKind
    number: str
    status: DocStatus
    client_id: uuid.UUID | None
    client_name: str | None
    event_id: uuid.UUID | None
    event_name: str | None
    doc_date: date
    valid_until: date | None
    title: str | None
    subtotal_paise: int
    tax_paise: int
    total_paise: int
    created_at: datetime
    updated_at: datetime


class PartyBlock(BaseModel):
    name: str
    company: str | None = None
    legal_name: str | None = None
    phone: str | None = None
    email: str | None = None
    address: str | None = None
    city: str | None = None
    state: str | None = None
    gstin: str | None = None


class DocOut(DocSummary):
    venue: str | None = None
    event_date: date | None = None
    notes: str | None
    terms: str | None
    lines: list[DocLineOut]
    business: PartyBlock
    client: PartyBlock | None
    # Work orders tied to an event: what the client has paid so far for that event.
    received_paise: int | None = None


class ExpenditureLine(BaseModel):
    description: str
    category: str | None
    quantity: float = 1
    rate_paise: int
    gst_rate_bp: int = 0
    line_date: date | None = None
    bill_no: str | None = None
    venue: str | None = None
