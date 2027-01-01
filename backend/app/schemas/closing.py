"""Event closing statement: everything an accountant checks before closing an event's books."""

import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel


class ClosingBill(BaseModel):
    txn_id: uuid.UUID
    date: date
    description: str
    amount_paise: int
    settled_paise: int
    pending_paise: int


class ClosingPayment(BaseModel):
    txn_id: uuid.UUID
    date: date
    kind: Literal["payment_in", "refund_out"]
    amount_paise: int  # a refund to the client is negative
    method: str | None
    reference: str | None


class ClosingVendor(BaseModel):
    vendor_id: uuid.UUID | None
    name: str  # "Other spends" for expenses with no vendor
    categories: list[str]
    billed_paise: int
    paid_paise: int
    pending_paise: int


class ClosingCategory(BaseModel):
    name: str
    amount_paise: int


class ClosingCheck(BaseModel):
    key: Literal["billed", "drafts", "client_paid", "vendors_paid"]
    ok: bool
    amount_paise: int = 0  # what is still open, when there is an amount
    count: int = 0  # drafts left


class EventClosing(BaseModel):
    event_id: uuid.UUID
    event_name: str
    status: str
    client_name: str | None
    start_date: date | None
    end_date: date | None
    venue: str | None
    # The summary the accountant asked for
    contract_value_paise: int
    billed_paise: int  # income booked to the event
    client_billing_paise: int  # billed, or the contract value while nothing is billed yet
    billing_from_contract: bool
    vendor_expenses_paise: int
    received_paise: int
    pending_from_client_paise: int
    vendor_paid_paise: int
    vendor_pending_paise: int
    profit_paise: int  # client billing - vendor expenses
    margin_bp: int | None
    cash_position_paise: int  # received - paid out, for this event
    # Detail
    client_bills: list[ClosingBill]
    client_payments: list[ClosingPayment]
    vendors: list[ClosingVendor]
    categories: list[ClosingCategory]
    checks: list[ClosingCheck]
    ready_to_close: bool
