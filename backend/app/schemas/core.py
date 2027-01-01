import base64
import binascii
import re
import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

EventStatus = Literal[
    "enquiry",
    "discussion",
    "quotation_sent",
    "negotiation",
    "confirmed",
    "planning",
    "upcoming",
    "ongoing",
    "completed",
    "cancelled",
]
EventType = Literal[
    "wedding", "corporate", "birthday", "exhibition", "concert", "conference", "private", "other"
]
Role = Literal["owner", "manager", "accountant"]
Lang = Literal["en", "hi", "mr"]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def _blank_to_none(v: object) -> object:
    return None if isinstance(v, str) and not v.strip() else v


# ------------------------------------------------------------------ org / me


class OrgIn(_In):
    name: str = Field(min_length=2, max_length=200)
    legal_name: str | None = Field(default=None, max_length=200)
    gstin: str | None = Field(default=None, max_length=15)
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=200)
    address: str | None = None
    city: str | None = Field(default=None, max_length=100)
    state: str | None = Field(default=None, max_length=100)
    gst_registered: bool = False
    default_language: Lang = "en"
    fy_start_month: int = Field(default=4, ge=1, le=12)


class OrgPatch(_In):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    legal_name: str | None = None
    gstin: str | None = None
    phone: str | None = None
    email: str | None = None
    address: str | None = None
    city: str | None = None
    state: str | None = None
    gst_registered: bool | None = None
    default_language: Lang | None = None


class OrgOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    legal_name: str | None
    gstin: str | None
    phone: str | None
    email: str | None
    address: str | None
    city: str | None
    state: str | None
    gst_registered: bool
    default_language: str
    fy_start_month: int
    is_demo: bool
    has_logo: bool = False


LOGO_MAX_BYTES = 300 * 1024


class LogoIn(BaseModel):
    """The business logo as a data URL. PNG, JPEG or WebP only (no SVG: it can carry script)."""

    data_url: str = Field(max_length=LOGO_MAX_BYTES * 4 // 3 + 64)

    @field_validator("data_url")
    @classmethod
    def _image(cls, v: str) -> str:
        m = re.fullmatch(r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)", v.strip())
        if not m:
            raise ValueError("The logo must be a PNG, JPEG or WebP image")
        try:
            raw = base64.b64decode(m.group(2), validate=True)
        except binascii.Error as e:
            raise ValueError("The logo file is damaged") from e
        if len(raw) > LOGO_MAX_BYTES:
            raise ValueError("The logo must be smaller than 300 KB")
        magic = {
            "png": raw.startswith(b"\x89PNG\r\n\x1a\n"),
            "jpeg": raw.startswith(b"\xff\xd8\xff"),
            "webp": raw[:4] == b"RIFF" and raw[8:12] == b"WEBP",
        }
        if not magic[m.group(1)]:
            raise ValueError("The logo file does not match its type")
        return v.strip()


class LogoOut(BaseModel):
    data_url: str | None


class MembershipOut(BaseModel):
    org: OrgOut
    role: str


class MeOut(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str | None
    preferred_language: str
    memberships: list[MembershipOut]


class MePatch(_In):
    full_name: str | None = Field(default=None, max_length=200)
    preferred_language: Lang | None = None


class MemberOut(BaseModel):
    user_id: uuid.UUID
    email: str
    full_name: str | None
    role: str


class MemberIn(_In):
    email: EmailStr
    role: Role


# ------------------------------------------------------------------ accounts / categories


class AccountOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    type: str
    subtype: str | None
    system_key: str | None
    is_money_account: bool
    is_active: bool
    bank_name: str | None
    account_number_last4: str | None
    balance_paise: int = 0  # natural-sign balance (positive = normal side)


class MoneyAccountIn(_In):
    name: str = Field(min_length=2, max_length=200)
    subtype: Literal["cash", "bank"] = "bank"
    bank_name: str | None = Field(default=None, max_length=200)
    account_number_last4: str | None = Field(default=None, pattern=r"^\d{4}$")
    ifsc: str | None = Field(default=None, max_length=11)


class AccountPatch(_In):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    is_active: bool | None = None
    bank_name: str | None = None
    account_number_last4: str | None = Field(default=None, pattern=r"^\d{4}$")


class CategoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    kind: str
    icon: str | None
    is_default: bool
    is_active: bool
    account_id: uuid.UUID


class CategoryIn(_In):
    name: str = Field(min_length=2, max_length=100)
    kind: Literal["expense", "income"]
    icon: str | None = Field(default=None, max_length=40)


class CategoryPatch(_In):
    name: str | None = Field(default=None, min_length=2, max_length=100)
    is_active: bool | None = None


# ------------------------------------------------------------------ clients / vendors


class ClientIn(_In):
    name: str = Field(min_length=1, max_length=200)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=200)
    company: str | None = Field(default=None, max_length=200)
    address: str | None = None
    city: str | None = Field(default=None, max_length=100)
    gstin: str | None = Field(default=None, max_length=15)
    source: str | None = Field(default=None, max_length=50)
    notes: str | None = None

    _b = field_validator(
        "phone", "email", "company", "city", "gstin", "source", "notes", "address", mode="before"
    )(_blank_to_none)


class ClientPatch(ClientIn):
    name: str | None = Field(default=None, min_length=1, max_length=200)  # type: ignore[assignment]
    aliases: list[str] | None = None  # type: ignore[assignment]
    is_active: bool | None = None


class ClientOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    aliases: list[str]
    phone: str | None
    email: str | None
    company: str | None
    address: str | None
    city: str | None
    gstin: str | None
    source: str | None
    notes: str | None
    is_active: bool
    created_at: datetime
    receivable_paise: int = 0
    advance_paise: int = 0
    total_business_paise: int = 0
    event_count: int = 0


VendorCategory = Literal[
    "caterer",
    "decorator",
    "photographer",
    "videographer",
    "venue",
    "dj_sound",
    "lighting",
    "transport",
    "freelancer",
    "labour",
    "equipment",
    "entertainment",
    "other",
]


class VendorIn(_In):
    name: str = Field(min_length=1, max_length=200)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    service_category: VendorCategory = "other"
    phone: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=200)
    address: str | None = None
    city: str | None = Field(default=None, max_length=100)
    gstin: str | None = Field(default=None, max_length=15)
    pan: str | None = Field(default=None, max_length=10)
    bank_account_name: str | None = Field(default=None, max_length=200)
    bank_account_number: str | None = Field(default=None, max_length=34)
    bank_ifsc: str | None = Field(default=None, max_length=11)
    upi_id: str | None = Field(default=None, max_length=100)
    agreed_rates: str | None = None
    performance_notes: str | None = None
    rating: int | None = Field(default=None, ge=1, le=5)

    _b = field_validator(
        "phone",
        "email",
        "city",
        "gstin",
        "pan",
        "bank_account_name",
        "bank_account_number",
        "bank_ifsc",
        "upi_id",
        "agreed_rates",
        "performance_notes",
        "address",
        mode="before",
    )(_blank_to_none)


class VendorPatch(VendorIn):
    name: str | None = Field(default=None, min_length=1, max_length=200)  # type: ignore[assignment]
    aliases: list[str] | None = None  # type: ignore[assignment]
    service_category: VendorCategory | None = None  # type: ignore[assignment]
    is_active: bool | None = None


class VendorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    aliases: list[str]
    service_category: str
    phone: str | None
    email: str | None
    address: str | None
    city: str | None
    gstin: str | None
    pan: str | None
    bank_account_name: str | None
    bank_account_number: str | None
    bank_ifsc: str | None
    upi_id: str | None
    agreed_rates: str | None
    performance_notes: str | None
    rating: int | None
    is_active: bool
    created_at: datetime
    payable_paise: int = 0
    advance_paise: int = 0
    total_spent_paise: int = 0
    event_count: int = 0


class StatementRow(BaseModel):
    txn_id: uuid.UUID
    date: date
    kind: str
    description: str
    event_name: str | None
    charged_paise: int  # client: billed to them / vendor: billed to us
    settled_paise: int  # client: received from them / vendor: paid to them
    balance_paise: int  # running; client: + they owe us; vendor: + we owe them
    is_reversal: bool = False


class Statement(BaseModel):
    party_id: uuid.UUID
    party_name: str
    rows: list[StatementRow]
    total_charged_paise: int
    total_settled_paise: int
    balance_paise: int


# ------------------------------------------------------------------ events


class BudgetLineIn(_In):
    category_id: uuid.UUID
    amount_paise: int = Field(ge=0, le=10**13)


class EventIn(_In):
    name: str = Field(min_length=2, max_length=200)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    event_type: EventType = "wedding"
    status: EventStatus = "confirmed"
    client_id: uuid.UUID | None = None
    start_date: date | None = None
    end_date: date | None = None
    venue: str | None = Field(default=None, max_length=300)
    city: str | None = Field(default=None, max_length=100)
    guest_count: int | None = Field(default=None, ge=0, le=1_000_000)
    contract_value_paise: int = Field(default=0, ge=0, le=10**13)
    budget_paise: int = Field(default=0, ge=0, le=10**13)
    notes: str | None = None
    budgets: list[BudgetLineIn] = Field(default_factory=list)


class EventPatch(_In):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    aliases: list[str] | None = None
    event_type: EventType | None = None
    status: EventStatus | None = None
    client_id: uuid.UUID | None = None
    start_date: date | None = None
    end_date: date | None = None
    venue: str | None = None
    city: str | None = None
    guest_count: int | None = Field(default=None, ge=0)
    contract_value_paise: int | None = Field(default=None, ge=0, le=10**13)
    budget_paise: int | None = Field(default=None, ge=0, le=10**13)
    notes: str | None = None


class BudgetLineOut(BaseModel):
    category_id: uuid.UUID
    category_name: str
    budget_paise: int
    actual_paise: int
    used_bp: int | None  # basis points of budget used (10000 = 100%)
    alert: Literal["none", "warning", "over"]


class EventFinancials(BaseModel):
    contract_value_paise: int
    budget_paise: int
    revenue_paise: int  # recognised income booked to this event
    expenses_paise: int
    profit_paise: int
    margin_bp: int | None  # profit / revenue, basis points
    expected_profit_paise: int  # contract value - budget
    cash_received_paise: int
    cash_paid_paise: int
    remaining_from_client_paise: int  # contract value - cash received (not below 0)
    receivable_paise: int  # billed but unpaid
    client_advance_paise: int  # received but not yet billed
    payable_paise: int  # vendor bills unpaid
    vendor_advance_paise: int
    budget_used_bp: int | None
    budget_alert: Literal["none", "warning", "over"]


class TaskOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    due_date: date | None
    assignee_name: str | None
    is_done: bool
    sort_order: int


class TaskIn(_In):
    title: str = Field(min_length=1, max_length=300)
    due_date: date | None = None
    assignee_name: str | None = Field(default=None, max_length=200)


class TaskPatch(_In):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    due_date: date | None = None
    assignee_name: str | None = None
    is_done: bool | None = None


class EventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    aliases: list[str]
    event_type: str
    status: str
    client_id: uuid.UUID | None
    client_name: str | None = None
    start_date: date | None
    end_date: date | None
    venue: str | None
    city: str | None
    guest_count: int | None
    contract_value_paise: int
    budget_paise: int
    notes: str | None
    created_at: datetime
    financials: EventFinancials | None = None


class EventDetail(EventOut):
    budgets: list[BudgetLineOut] = []
    tasks: list[TaskOut] = []
