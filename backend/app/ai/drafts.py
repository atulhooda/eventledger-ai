"""AI drafts: the only path from the assistant to a business change.

Flow: a tool builds a draft from what the user said (names, spoken amounts) → the
backend resolves names to records and lists *issues* (missing, ambiguous, open bill…) →
the user reviews/edits (every edit bumps `version`) → the user confirms a specific
`(id, version)` → the draft is executed through the normal services (ledger, events,
parties) with an idempotency key, inside its own savepoint.

The LLM can create and edit drafts, never confirm them.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import matching
from app.ai.fmt import day, inr
from app.ai.normalize import parse_amount, parse_date
from app.ai.said import Said, payment_date
from app.core.auth import ROLE_PERMISSIONS, OrgContext, Permission
from app.core.dates import IST, today_ist
from app.core.errors import AppError, Conflict, Forbidden, NotFound, ValidationFailed
from app.models import (
    Account,
    AiDocument,
    AiDraft,
    Client,
    Event,
    Transaction,
    TransactionCategory,
    Vendor,
)
from app.models.ai import OPEN_DRAFT
from app.models.events import EventBudget
from app.schemas.core import (
    BudgetLineIn,
    ClientIn,
    EventIn,
    EventPatch,
    EventStatus,
    EventType,
    VendorCategory,
    VendorIn,
)
from app.schemas.transactions import AllocationIn, PaymentMethod, TxnIn
from app.services import events as events_svc
from app.services import parties as parties_svc
from app.services import transactions as txn_svc
from app.services.common import audit, get_in_org

DraftTxnKind = Literal[
    "expense", "income", "payment_in", "payment_out", "transfer", "refund_in", "refund_out"
]
SIMPLE_LABEL = {
    "expense": "Money Out · expense",
    "income": "Money In · income",
    "payment_in": "Money In · payment received",
    "payment_out": "Money Out · payment to vendor",
    "transfer": "Transfer between accounts",
    "refund_in": "Money In · refund from vendor",
    "refund_out": "Money Out · refund to client",
}

NEEDS = {
    "transaction": Permission.WRITE_TXN,
    "correction": Permission.REVERSE_TXN,
    "event_create": Permission.MANAGE_EVENTS,
    "event_update": Permission.MANAGE_EVENTS,
    "budget": Permission.MANAGE_EVENTS,
    "client_create": Permission.MANAGE_PARTIES,
    "vendor_create": Permission.MANAGE_PARTIES,
}


def can(ctx: OrgContext, perm: Permission) -> bool:
    return perm in ROLE_PERMISSIONS.get(ctx.role, frozenset())


def to_paise(value: Any) -> int | None:
    """Model-provided rupee value → integer paise (via Decimal, never float arithmetic)."""
    if value is None or value == "":
        return None
    try:
        d = Decimal(str(value).replace(",", "").replace("₹", "").strip())
    except InvalidOperation:
        return parse_amount(str(value))
    if d <= 0:
        return None
    return int((d * 100).quantize(Decimal("1")))


def _iso(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _issue(
    field: str,
    code: str,
    message: str,
    blocking: bool,
    candidates: list[dict[str, Any]] | None = None,
    **params: str,
) -> dict[str, Any]:
    """`message` is English (the model reads it); `params` let the UI render it localised."""
    out: dict[str, Any] = {"field": field, "code": code, "message": message, "blocking": blocking}
    if candidates:
        out["candidates"] = candidates
    if params:
        out["params"] = params
    return out


# ---------------------------------------------------------------- tool argument models


class _Args(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


class TxnArgs(_Args):
    """What the model (or the offline parser) sends: words as spoken, not ids."""

    kind: DraftTxnKind = Field(
        description=(
            "expense = money spent / a vendor bill; income = money billed or earned; "
            "payment_in = money received from a client (advance or against a bill); "
            "payment_out = money paid to a vendor against a bill or as an advance; "
            "transfer = between own cash/bank accounts; refund_in/refund_out."
        )
    )
    amount: float | str | None = Field(
        default=None, description="Amount in rupees as a plain number, e.g. 25000"
    )
    amount_spoken: str | None = Field(
        default=None, description="The amount exactly as the user said it, e.g. '25 hazaar'"
    )
    date: str | None = Field(default=None, description="YYYY-MM-DD if known")
    date_spoken: str | None = Field(default=None, description="As said: 'kal', 'Saturday'")
    category: str | None = Field(default=None, description="Category name from the list")
    event: str | None = Field(default=None, description="Event name as said")
    client: str | None = None
    vendor: str | None = Field(
        default=None, description="Vendor name, or the role said ('decoration wale')"
    )
    payment_method: PaymentMethod | None = None
    account: str | None = Field(default=None, description="Named cash/bank account, if any")
    to_account: str | None = Field(default=None, description="Transfers: destination account")
    paid_now: float | str | None = Field(
        default=None,
        description="expense/income only: part paid/received right now if not the full amount",
    )
    as_advance: bool | None = Field(
        default=None,
        description="payment_in/payment_out: true if the user called it an advance",
    )
    description: str | None = Field(default=None, max_length=300)
    due_date: str | None = None
    invoice_number: str | None = Field(default=None, max_length=50)
    gstin: str | None = Field(default=None, max_length=15)
    tax: float | str | None = Field(default=None, description="GST amount in rupees, if stated")


class DraftChanges(_Args):
    """Edits from the model (names) or the review UI (ids). Only given fields change."""

    kind: DraftTxnKind | None = None
    amount: float | str | None = None
    amount_paise: int | None = Field(default=None, gt=0, le=10**13)
    date: str | None = None
    category: str | None = None
    category_id: uuid.UUID | None = None
    event: str | None = None
    event_id: uuid.UUID | None = None
    clear_event: bool | None = None
    client: str | None = None
    client_id: uuid.UUID | None = None
    vendor: str | None = None
    vendor_id: uuid.UUID | None = None
    clear_vendor: bool | None = None
    payment_method: PaymentMethod | None = None
    account_id: uuid.UUID | None = None
    to_account_id: uuid.UUID | None = None
    paid_now: float | str | None = None
    paid_now_paise: int | None = Field(default=None, ge=0)
    as_advance: bool | None = None
    treat_as: Literal["new_expense", "bill_payment"] | None = None
    description: str | None = None
    # event drafts
    name: str | None = None
    event_type: EventType | None = None
    status: EventStatus | None = None
    start_date: str | None = None
    budget: float | str | None = None
    contract_value: float | str | None = None
    venue: str | None = None
    city: str | None = None
    guest_count: int | None = Field(default=None, ge=0)
    # party drafts
    phone: str | None = None
    service_category: VendorCategory | None = None


class EventArgs(_Args):
    name: str = Field(min_length=2, max_length=200)
    event_type: EventType | None = None
    status: EventStatus | None = Field(default=None, description="Default 'confirmed'")
    client: str | None = None
    date: str | None = Field(default=None, description="Start date YYYY-MM-DD")
    date_spoken: str | None = None
    end_date: str | None = None
    venue: str | None = None
    city: str | None = None
    guest_count: int | None = Field(default=None, ge=0)
    budget: float | str | None = Field(default=None, description="Spending budget, rupees")
    contract_value: float | str | None = Field(default=None, description="Client pays, rupees")
    notes: str | None = None


class EventUpdateArgs(_Args):
    event: str = Field(description="Event name as said")
    status: EventStatus | None = None
    date: str | None = None
    end_date: str | None = None
    venue: str | None = None
    city: str | None = None
    guest_count: int | None = Field(default=None, ge=0)
    budget: float | str | None = None
    contract_value: float | str | None = None
    notes: str | None = None


class BudgetArgs(_Args):
    event: str
    category: str
    amount: float | str


class PartyArgs(_Args):
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=20)
    city: str | None = Field(default=None, max_length=100)
    service_category: VendorCategory | None = Field(default=None, description="Vendors only")
    notes: str | None = None

    @field_validator("phone")
    @classmethod
    def _digits(cls, v: str | None) -> str | None:
        return v if v is None else "".join(ch for ch in v if ch.isdigit() or ch in "+ ")[:20]


class CorrectionArgs(_Args):
    transaction_id: uuid.UUID = Field(description="id from search_transactions")
    action: Literal["undo", "correct"] = Field(
        description="undo = reverse the entry; correct = reverse and re-enter with changes"
    )
    reason: str = Field(min_length=2, max_length=300)
    amount: float | str | None = None
    date: str | None = None
    category: str | None = None
    event: str | None = None
    payment_method: PaymentMethod | None = None
    description: str | None = None


# ---------------------------------------------------------------- resolution helpers


def _resolve_into(
    db: Session,
    ctx: OrgContext,
    p: dict[str, Any],
    field: str,
    kind: matching.Kind,
    query: str | None,
    *,
    prefer_id: uuid.UUID | None = None,
    category_kind: str | None = None,
    allow_new: bool = False,
) -> None:
    """Resolve `query` into p[f"{field}_id"], recording ambiguity/suggestions in p["_open"]."""
    p.setdefault("_open", {})
    p["_open"].pop(field, None)
    if not query:
        return
    r = matching.resolve(db, ctx, kind, query, prefer_id=prefer_id, category_kind=category_kind)
    if r.status == "matched" and r.match:
        p[f"{field}_id"] = str(r.match.id)
        p.pop(f"new_{field}_name", None)
    elif r.status == "suggested" and r.match:
        p[f"{field}_id"] = str(r.match.id)
        p["_open"][field] = {"code": "suggested", **r.as_dict()}
    elif r.status == "ambiguous":
        p[f"{field}_id"] = None
        p["_open"][field] = {"code": "ambiguous", **r.as_dict()}
    else:
        p[f"{field}_id"] = None
        if allow_new and len(query) >= 3:
            p[f"new_{field}_name"] = query.strip().title() if query.isascii() else query.strip()
        else:
            p["_open"][field] = {"code": "not_found", **r.as_dict()}


def _infer_vendor(db: Session, ctx: OrgContext, p: dict[str, Any], role_text: str) -> None:
    """ "decoration wale" → the event's decorator if there is exactly one; else ask."""
    cat = matching.category_hint(role_text)
    vtype = matching.VENDOR_TYPE_OF_CATEGORY.get(cat or "")
    p.setdefault("_open", {})
    p["_open"].pop("vendor", None)
    if not vtype:
        return
    q = select(Vendor).where(
        Vendor.org_id == ctx.org_id, Vendor.is_active.is_(True), Vendor.service_category == vtype
    )
    vendors = list(db.scalars(q).all())
    if p.get("event_id"):
        used = set(
            db.scalars(
                select(Transaction.vendor_id).where(
                    Transaction.org_id == ctx.org_id,
                    Transaction.event_id == uuid.UUID(p["event_id"]),
                    Transaction.vendor_id.is_not(None),
                )
            ).all()
        )
        on_event = [v for v in vendors if v.id in used]
        if on_event:
            vendors = on_event
    cands = [{"id": str(v.id), "name": v.name, "detail": v.service_category} for v in vendors]
    if len(vendors) == 1:
        p["vendor_id"] = str(vendors[0].id)
        p["_open"]["vendor"] = {
            "code": "inferred",
            "query": role_text,
            "match": cands[0],
            "candidates": cands,
        }
    elif len(vendors) > 1:
        p["vendor_id"] = None
        p["_open"]["vendor"] = {
            "code": "ambiguous",
            "query": role_text,
            "match": None,
            "candidates": cands[:6],
        }


def build_txn(
    db: Session,
    ctx: OrgContext,
    a: TxnArgs,
    *,
    prefer_event_id: uuid.UUID | None = None,
    default_event_id: uuid.UUID | None = None,
    said: Said | None = None,
) -> dict[str, Any]:
    today = today_ist()
    if said is not None:
        a = _vendor_payment_kind(db, ctx, a, said)
    p: dict[str, Any] = {"kind": a.kind, "_open": {}, "_notes": []}
    model_paise = to_paise(a.amount)
    spoken_paise = parse_amount(a.amount_spoken) if a.amount_spoken else None
    p["amount_paise"] = spoken_paise or model_paise
    if spoken_paise and model_paise and spoken_paise != model_paise:
        p["_notes"].append(
            {
                "field": "amount",
                "code": "heard_amount",
                "message": f"Heard “{a.amount_spoken}” = {inr(spoken_paise)} "
                f"(assistant read {inr(model_paise)}). Please check the amount.",
                "params": {
                    "spoken": str(a.amount_spoken),
                    "heard": inr(spoken_paise),
                    "read": inr(model_paise),
                },
            }
        )
    elif said is not None:
        p["amount_paise"] = said.check_amount(p, "amount", p["amount_paise"], override=False)
    # A day the user mentioned but the model dropped must not quietly become today.
    heard_day = a.date_spoken or (said.now if said is not None and not a.date else None)
    d = payment_date(
        _iso(a.date), parse_date(heard_day, today, "past") if heard_day else None, today
    )
    p["txn_date"] = (d or today).isoformat()
    p["due_date"] = (_iso(a.due_date) or None) and a.due_date
    p["payment_method"] = a.payment_method
    p["description"] = a.description
    p["invoice_number"] = a.invoice_number
    p["gstin"] = (a.gstin or "").upper() or None
    p["tax_paise"] = to_paise(a.tax) or 0
    if a.kind in ("expense", "income"):
        cat_query = (
            a.category
            or matching.category_hint(a.description or "")
            or matching.category_hint(a.vendor or "")
        )
        p["category_id"] = None
        _resolve_into(db, ctx, p, "category", "category", cat_query, category_kind=a.kind)
    _resolve_into(db, ctx, p, "event", "event", a.event, prefer_id=prefer_event_id)
    if not a.event and default_event_id and a.kind in ("expense", "income", "payment_out"):
        p["event_id"] = str(default_event_id)
        p["_notes"].append(
            {"field": "event", "code": "inferred", "message": "Event taken from the open page"}
        )
    if a.kind in ("payment_in", "refund_out", "income"):
        _resolve_into(db, ctx, p, "client", "client", a.client, allow_new=True)
    if a.kind in ("expense", "payment_out", "refund_in"):
        if a.vendor and matching.is_role_phrase(a.vendor):
            _infer_vendor(db, ctx, p, a.vendor)
        else:
            _resolve_into(db, ctx, p, "vendor", "vendor", a.vendor, allow_new=True)
    if a.account:
        _resolve_into(db, ctx, p, "account", "account", a.account)
    if a.kind == "transfer":
        _resolve_into(db, ctx, p, "to_account", "account", a.to_account)
    paid = to_paise(a.paid_now)
    if a.kind in ("expense", "income") and a.paid_now is not None:
        if said is not None:  # "aadha diya" is arithmetic the words don't spell out: note only
            paid = said.check_amount(p, "amount", paid, override=False)
        p["upfront_paid_paise"] = paid or 0
    p["as_advance"] = bool(a.as_advance)
    return p


def wrong_side(db: Session, ctx: OrgContext, a: TxnArgs, said: Said) -> str | None:
    """Tell the model when the person it named is on the other side of the books.

    "ग्रँड लॉन्सला … दिला" (paid to a vendor) read as money received would flip the entry. Only
    a name that fits a record on the other side, and none on its own side, counts.
    """
    ours = a.kind in ("payment_in", "income", "refund_out")
    name = a.client if ours else a.vendor
    if a.kind == "payment_in" and said.one_amount and (named := said.vendors()):
        # The client may be filled in from the event, with the vendor who was named left out.
        return (
            f"The user named the vendor {named[0]}. Read the message again: if the money was paid "
            f"TO {named[0]}, call again with vendor set and kind=expense (or payment_out with "
            "as_advance=true if called an advance). If a client really did pay the business, make "
            "the same call again."
        )
    if not name or a.kind == "transfer" or matching.is_role_phrase(name):
        return None
    hit: dict[str, dict[str, Any]] = {}
    for side in ("client", "vendor"):
        hit[side] = {"_open": {}, "_notes": []}
        _resolve_into(db, ctx, hit[side], side, side, name, allow_new=True)
    own, other = ("client", "vendor") if ours else ("vendor", "client")
    if hit[own].get(f"{own}_id") or hit[own]["_open"] or not hit[other].get(f"{other}_id"):
        return None
    if ours:
        return (
            f"{name} is a vendor, not a client. Read the message again: money paid TO a vendor is "
            "expense (or payment_out with as_advance=true if called an advance); money a vendor "
            "gave back is refund_in. Call again with `vendor` set."
        )
    return (
        f"{name} is a client, not a vendor. Read the message again: money received FROM a client "
        "is payment_in; money given back to a client is refund_out. Call again with `client` set."
    )


def _vendor_payment_kind(db: Session, ctx: OrgContext, a: TxnArgs, said: Said) -> TxnArgs:
    """Money paid to a vendor is an expense unless it settles a recorded bill or the user
    called it an advance. A wrong "advance" would leave the cost out of profit and loss."""
    if said.advance():
        if a.kind == "expense" and a.as_advance:
            return a.model_copy(update={"kind": "payment_out"})
        return a
    if a.kind != "payment_out":
        return a
    probe: dict[str, Any] = {"_open": {}, "_notes": []}
    if a.vendor and matching.is_role_phrase(a.vendor):
        _infer_vendor(db, ctx, probe, a.vendor)
    else:
        _resolve_into(db, ctx, probe, "vendor", "vendor", a.vendor, allow_new=True)
    if _open_bills_for(db, ctx, probe, "expense"):
        return a.model_copy(update={"as_advance": None})
    return a.model_copy(update={"kind": "expense", "as_advance": None})


# ---------------------------------------------------------------- evaluation


def _open_bills_for(db: Session, ctx: OrgContext, p: dict[str, Any], bill_kind: str) -> list[Any]:
    party = "vendor_id" if bill_kind == "expense" else "client_id"
    pid = p.get(party)
    if not pid:
        return []
    bills = txn_svc.open_bills(db, ctx, kind=bill_kind, **{party: uuid.UUID(pid)})
    if p.get("event_id"):
        same = [b for b in bills if b.event_id and str(b.event_id) == p["event_id"]]
        if same:
            return same
    return bills


def _auto_allocate(db: Session, ctx: OrgContext, p: dict[str, Any]) -> None:
    """Payments settle the party's oldest open bills first (event-matched bills first)."""
    p["allocations"] = []
    if p["kind"] not in ("payment_in", "payment_out") or p.get("as_advance"):
        return
    if not p.get("amount_paise"):
        return
    bill_kind = "income" if p["kind"] == "payment_in" else "expense"
    left = int(p["amount_paise"])
    for b in _open_bills_for(db, ctx, p, bill_kind):
        if left <= 0:
            break
        take = min(left, int(b.outstanding_paise or 0))
        if take > 0:
            label = b.description or txn_svc.KIND_LABEL.get(b.kind, "Bill")
            p["allocations"].append(
                {
                    "target_txn_id": str(b.id),
                    "amount_paise": take,
                    "label": f"{label} · {day(b.txn_date)}",
                }
            )
            left -= take


def evaluate(db: Session, ctx: OrgContext, d: AiDraft) -> list[dict[str, Any]]:
    p = d.payload
    issues: list[dict[str, Any]] = []
    for n in p.get("_notes", []):
        issues.append({**n, "blocking": False})
    for fld, info in (p.get("_open") or {}).items():
        code = info.get("code")
        cands = info.get("candidates") or []
        if code == "ambiguous":
            names = ", ".join(c["name"] for c in cands[:4])
            issues.append(
                _issue(fld, "ambiguous", f"Which {fld} — {names}?", True, cands, names=names)
            )
        elif code == "not_found":
            issues.append(
                _issue(
                    fld,
                    "not_found",
                    f"No {fld} called “{info.get('query')}” found",
                    True,
                    cands,
                    query=str(info.get("query") or ""),
                )
            )
        elif code == "suggested" and info.get("match"):
            issues.append(
                _issue(
                    fld,
                    "suggested",
                    f"Matched “{info.get('query')}” to {info['match']['name']} — please check",
                    False,
                    cands,
                    query=str(info.get("query") or ""),
                    match=info["match"]["name"],
                )
            )
        elif code == "inferred" and info.get("match"):
            issues.append(
                _issue(
                    fld,
                    "inferred",
                    f"Took {info['match']['name']} as the {fld}",
                    False,
                    cands,
                    match=info["match"]["name"],
                )
            )
    if d.kind == "transaction":
        issues += _evaluate_txn(db, ctx, p)
    elif d.kind == "event_create":
        if not p.get("name"):
            issues.append(_issue("name", "missing", "What is the event called?", True))
        if p.get("new_client_name"):
            issues.append(
                _issue(
                    "client",
                    "new",
                    f"New client “{p['new_client_name']}” will be added",
                    False,
                    name=p["new_client_name"],
                )
            )
    elif d.kind in ("event_update", "budget"):
        if not p.get("event_id") and "event" not in (p.get("_open") or {}):
            issues.append(_issue("event", "missing", "Which event?", True))
        if d.kind == "budget" and not p.get("category_id") and "category" not in p.get("_open", {}):
            issues.append(_issue("category", "missing", "Which budget category?", True))
    elif d.kind in ("client_create", "vendor_create"):
        kind: matching.Kind = "client" if d.kind == "client_create" else "vendor"
        r = matching.resolve(db, ctx, kind, p.get("name"))
        if r.status in ("matched", "ambiguous") and r.candidates:
            issues.append(
                _issue(
                    "name",
                    "similar",
                    f"Similar {kind} already exists: {r.candidates[0].name}",
                    False,
                    [c for c in r.as_dict()["candidates"]],
                    name=r.candidates[0].name,
                )
            )
    elif d.kind == "correction":
        t = db.get(Transaction, uuid.UUID(p["transaction_id"]))
        if t is None or t.org_id != ctx.org_id:
            issues.append(_issue("transaction", "not_found", "That entry was not found", True))
        elif t.status != "confirmed":
            issues.append(_issue("transaction", "state", "Only confirmed entries can change", True))
    if not can(ctx, NEEDS[d.kind]):
        issues.append(_issue("permission", "forbidden", "Your role cannot make this change", True))
    return issues


def _evaluate_txn(db: Session, ctx: OrgContext, p: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    k = p["kind"]
    opened = p.get("_open") or {}
    if not p.get("amount_paise"):
        out.append(_issue("amount", "missing", "How much was it?", True))
    if k in ("expense", "income") and not p.get("category_id") and "category" not in opened:
        out.append(_issue("category", "missing", "Which category is this?", True))
    needs_party = {
        "payment_in": "client",
        "refund_out": "client",
        "payment_out": "vendor",
        "refund_in": "vendor",
    }
    party = needs_party.get(k)
    if party and not (p.get(f"{party}_id") or p.get(f"new_{party}_name")) and party not in opened:
        q = "Who paid you?" if party == "client" else "Which vendor was paid?"
        out.append(_issue(party, "missing", q, True))
    if k == "transfer" and not p.get("to_account_id") and "to_account" not in opened:
        out.append(_issue("to_account", "missing", "Moved into which account?", True))
    for party in ("client", "vendor"):
        if p.get(f"new_{party}_name"):
            out.append(
                _issue(
                    party,
                    "new",
                    f"New {party} “{p[f'new_{party}_name']}” will be added",
                    False,
                    name=p[f"new_{party}_name"],
                )
            )
    if (
        p.get("upfront_paid_paise") is not None
        and p.get("amount_paise")
        and p["upfront_paid_paise"] > p["amount_paise"]
    ):
        out.append(_issue("paid_now", "invalid", "Paid now is more than the total", True))
    # A "payment" to a vendor who already has an unpaid bill is usually that bill being
    # settled. Recording it as a fresh expense would count the cost twice — so ask.
    if k == "expense" and p.get("vendor_id") and not p.get("treat_as"):
        bills = _open_bills_for(db, ctx, p, "expense")
        if bills:
            due = sum(int(b.outstanding_paise or 0) for b in bills)
            out.append(
                _issue(
                    "treat_as",
                    "open_bill",
                    f"This vendor already has {inr(due)} unpaid. Is this a payment against that "
                    "bill, or a new expense?",
                    True,
                    [
                        {"id": "bill_payment", "name": "Payment against the unpaid bill"},
                        {"id": "new_expense", "name": "A new expense"},
                    ],
                    side="vendor",
                    due=inr(due),
                )
            )
    if k == "income" and p.get("client_id") and not p.get("treat_as"):
        bills = _open_bills_for(db, ctx, p, "income")
        if bills and p.get("upfront_paid_paise") is None:
            due = sum(int(b.outstanding_paise or 0) for b in bills)
            out.append(
                _issue(
                    "treat_as",
                    "open_bill",
                    f"This client already owes {inr(due)}. Is this money received against that "
                    "bill, or a new bill?",
                    True,
                    [
                        {"id": "bill_payment", "name": "Money received against the bill"},
                        {"id": "new_expense", "name": "A new bill"},
                    ],
                    side="client",
                    due=inr(due),
                )
            )
    _auto_allocate(db, ctx, p)
    if k in ("payment_in", "payment_out") and p.get("amount_paise"):
        settled = sum(a["amount_paise"] for a in p.get("allocations", []))
        rest = int(p["amount_paise"]) - settled
        who = (
            "client advance (Money to Pay back / adjust later)"
            if k == "payment_in"
            else ("advance given to the vendor")
        )
        if rest > 0:
            out.append(
                _issue(
                    "allocations",
                    "advance",
                    f"{inr(rest)} kept as {who}",
                    False,
                    amount=inr(rest),
                    side="client" if k == "payment_in" else "vendor",
                )
            )
    try:
        txn_date = date.fromisoformat(p["txn_date"])
    except (KeyError, ValueError):
        txn_date = today_ist()
    if txn_date > today_ist() + timedelta(days=1):
        out.append(
            _issue(
                "date",
                "future",
                f"Date is in the future ({day(txn_date)})",
                False,
                date=txn_date.isoformat(),
            )
        )
    if p.get("amount_paise"):
        probe = Transaction(
            id=uuid.uuid4(),
            org_id=ctx.org_id,
            kind=k,
            amount_paise=int(p["amount_paise"]),
            txn_date=txn_date,
            vendor_id=_uuid(p.get("vendor_id")),
            client_id=_uuid(p.get("client_id")),
            category_id=_uuid(p.get("category_id")),
        )
        dups = txn_svc.find_duplicates(db, ctx, probe)
        if dups:
            out.append(
                _issue(
                    "duplicate",
                    "duplicate",
                    "A similar entry already exists (same amount within 3 days)",
                    False,
                    [{"id": str(x), "name": "Existing entry"} for x in dups],
                )
            )
    return out


def _uuid(v: Any) -> uuid.UUID | None:
    if not v:
        return None
    return v if isinstance(v, uuid.UUID) else uuid.UUID(str(v))


def refresh(db: Session, ctx: OrgContext, d: AiDraft) -> AiDraft:
    d.issues = evaluate(db, ctx, d)
    if d.status in OPEN_DRAFT:
        d.status = "needs_info" if any(i["blocking"] for i in d.issues) else "ready"
    # JSONB change tracking needs a fresh object
    d.payload = dict(d.payload)
    db.flush()
    return d


# ---------------------------------------------------------------- create / edit / cancel


def create(
    db: Session,
    ctx: OrgContext,
    kind: str,
    payload: dict[str, Any],
    *,
    conversation_id: uuid.UUID | None,
    source: str = "chat",
    batch_id: uuid.UUID | None = None,
    document_id: uuid.UUID | None = None,
) -> AiDraft:
    if not can(ctx, NEEDS[kind]):
        raise Forbidden("Your role cannot make this change")
    d = AiDraft(
        org_id=ctx.org_id,
        user_id=ctx.user_id,
        conversation_id=conversation_id,
        kind=kind,
        source=source,
        batch_id=batch_id,
        document_id=document_id,
        payload=payload,
        version=1,
        status="needs_info",
    )
    db.add(d)
    db.flush()
    return refresh(db, ctx, d)


def get_own(db: Session, ctx: OrgContext, draft_id: uuid.UUID, lock: bool = False) -> AiDraft:
    q = select(AiDraft).where(
        AiDraft.id == draft_id, AiDraft.org_id == ctx.org_id, AiDraft.user_id == ctx.user_id
    )
    if lock:
        q = q.with_for_update()
    d = db.scalar(q)
    if d is None:
        raise NotFound("Draft not found")
    return d


def _set_id(
    db: Session, ctx: OrgContext, p: dict[str, Any], field: str, model: type, value: uuid.UUID
) -> None:
    obj: Any = get_in_org(db, model, value, ctx, field.replace("_", " ").title())
    if (
        model is TransactionCategory
        and p.get("kind") in ("expense", "income")
        and obj.kind != p["kind"]
    ):
        raise ValidationFailed("That category is for a different kind of entry")
    if model is Account and not obj.is_money_account:
        raise ValidationFailed("Choose a cash or bank account")
    p[f"{field}_id"] = str(value)
    p.get("_open", {}).pop(field, None)
    p.pop(f"new_{field}_name", None)


def apply_changes(
    db: Session, ctx: OrgContext, d: AiDraft, ch: DraftChanges, said: Said | None = None
) -> AiDraft:
    """`said` is given when the model asks for the change, not when the user edits the card."""
    if d.status not in OPEN_DRAFT:
        raise Conflict(f"This draft is already {d.status}")
    p = dict(d.payload)
    p["_open"] = dict(p.get("_open") or {})
    p["_notes"] = [n for n in p.get("_notes", []) if n.get("code") != "inferred"]
    data = ch.model_dump(exclude_unset=True)
    if d.kind == "transaction":
        if "kind" in data and ch.kind:
            p["kind"] = ch.kind
        if ch.treat_as == "bill_payment":
            p["kind"] = "payment_out" if p["kind"] == "expense" else "payment_in"
            p["category_id"] = None
            p["_open"].pop("category", None)
            p["treat_as"] = "bill_payment"
        elif ch.treat_as == "new_expense":
            p["treat_as"] = "new_expense"
        if "amount_paise" in data or "amount" in data:
            was = p.get("amount_paise")
            p["amount_paise"] = ch.amount_paise or to_paise(ch.amount)
            p["_notes"] = [n for n in p["_notes"] if n.get("field") != "amount"]
            if said is not None:
                p["amount_paise"] = said.check_amount(p, "amount", p["amount_paise"], was)
        if ch.date:
            dd = _iso(ch.date) or parse_date(ch.date, today_ist(), "past")
            if dd:
                p["txn_date"] = dd.isoformat()
        for name_field, kind_, extra in (
            ("category", "category", {"category_kind": p["kind"]}),
            ("event", "event", {}),
        ):
            if data.get(f"{name_field}_id"):
                id_model: type = TransactionCategory if name_field == "category" else Event
                _set_id(db, ctx, p, name_field, id_model, data[f"{name_field}_id"])
            elif data.get(name_field):
                _resolve_into(db, ctx, p, name_field, kind_, data[name_field], **extra)  # type: ignore[arg-type]
        if ch.clear_event:
            p["event_id"] = None
            p["_open"].pop("event", None)
        for party, model in (("client", Client), ("vendor", Vendor)):
            if data.get(f"{party}_id"):
                _set_id(db, ctx, p, party, model, data[f"{party}_id"])
            elif data.get(party):
                q = data[party]
                if party == "vendor" and matching.is_role_phrase(q):
                    _infer_vendor(db, ctx, p, q)
                else:
                    _resolve_into(db, ctx, p, party, party, q, allow_new=True)  # type: ignore[arg-type]
        if ch.clear_vendor:
            p["vendor_id"] = None
            p.pop("new_vendor_name", None)
            p["_open"].pop("vendor", None)
        if ch.account_id:
            _set_id(db, ctx, p, "account", Account, ch.account_id)
        if ch.to_account_id:
            _set_id(db, ctx, p, "to_account", Account, ch.to_account_id)
        if "payment_method" in data:
            p["payment_method"] = ch.payment_method
        if "paid_now_paise" in data or "paid_now" in data:
            v = ch.paid_now_paise if "paid_now_paise" in data else to_paise(ch.paid_now)
            if said is not None:
                v = said.check_amount(p, "amount", v, override=False)
            p["upfront_paid_paise"] = v
        if "as_advance" in data and (said is None or not ch.as_advance or said.advance()):
            p["as_advance"] = bool(ch.as_advance)
        if "description" in data:
            p["description"] = ch.description
    elif d.kind in ("event_create", "event_update"):
        _apply_event_changes(db, ctx, p, ch, data, said)
    elif d.kind == "budget":
        if data.get("amount") is not None or data.get("amount_paise"):
            was = p.get("amount_paise")
            p["amount_paise"] = ch.amount_paise or to_paise(ch.amount)
            if said is not None:
                p["amount_paise"] = said.check_amount(p, "amount", p["amount_paise"], was)
        if ch.category_id:
            _set_id(db, ctx, p, "category", TransactionCategory, ch.category_id)
        elif ch.category:
            _resolve_into(db, ctx, p, "category", "category", ch.category, category_kind="expense")
    elif d.kind in ("client_create", "vendor_create"):
        for f in ("name", "phone", "city", "service_category"):
            if f in data:
                p[f] = data[f]
    elif d.kind == "correction":
        if "amount" in data or "amount_paise" in data:
            was = p.get("amount_paise")
            p["amount_paise"] = ch.amount_paise or to_paise(ch.amount)
            if said is not None:
                p["amount_paise"] = said.check_amount(p, "amount", p["amount_paise"], was)
        if ch.description is not None:
            p["description"] = ch.description
    d.payload = p
    d.version += 1
    d.error = None
    return refresh(db, ctx, d)


def _apply_event_changes(
    db: Session, ctx: OrgContext, p: dict[str, Any], ch: DraftChanges, data: dict[str, Any],
    said: Said | None = None,
) -> None:  # fmt: skip
    target = p if p.get("_kind") != "update" else p.setdefault("changes", {})
    for f in ("name", "event_type", "status", "venue", "city", "guest_count"):
        if f in data:
            target[f] = data[f]
    if ch.start_date or ch.date:
        dd = _iso(ch.start_date or ch.date) or parse_date(
            ch.start_date or ch.date or "", today_ist(), "future"
        )
        if dd:
            target["start_date"] = dd.isoformat()
    if ch.budget is not None:
        target["budget_paise"] = _event_money(p, "budget", ch.budget, said)
    if ch.contract_value is not None:
        target["contract_value_paise"] = _event_money(p, "contract", ch.contract_value, said)
    if ch.client_id:
        _set_id(db, ctx, p, "client", Client, ch.client_id)
    elif ch.client:
        _resolve_into(db, ctx, p, "client", "client", ch.client, allow_new=True)
    if p.get("_kind") == "update":
        if ch.event_id:
            _set_id(db, ctx, p, "event", Event, ch.event_id)
        elif ch.event:
            _resolve_into(db, ctx, p, "event", "event", ch.event)


def cancel(db: Session, ctx: OrgContext, d: AiDraft) -> AiDraft:
    if d.status not in OPEN_DRAFT:
        raise Conflict(f"This draft is already {d.status}")
    d.status = "cancelled"
    db.flush()
    audit(db, ctx, "ai_cancel", d)
    return d


# ---------------------------------------------------------------- builders for other kinds


def _event_money(p: dict[str, Any], fld: str, value: Any, said: Said | None) -> int:
    paise = to_paise(value)
    if said is not None:
        paise = said.check_amount(p, fld, paise)
    return paise or 0


def build_event(
    db: Session, ctx: OrgContext, a: EventArgs, said: Said | None = None
) -> dict[str, Any]:
    p: dict[str, Any] = {"_kind": "create", "_open": {}, "_notes": [], "name": a.name.strip()}
    p["event_type"] = a.event_type or "other"
    p["status"] = a.status or "confirmed"
    dd = _iso(a.date) or (
        parse_date(a.date_spoken, today_ist(), "future") if a.date_spoken else None
    )
    p["start_date"] = dd.isoformat() if dd else None
    p["end_date"] = (_iso(a.end_date) or None) and a.end_date
    p["venue"], p["city"], p["guest_count"], p["notes"] = a.venue, a.city, a.guest_count, a.notes
    p["budget_paise"] = _event_money(p, "budget", a.budget, said)
    p["contract_value_paise"] = _event_money(p, "contract", a.contract_value, said)
    _resolve_into(db, ctx, p, "client", "client", a.client, allow_new=True)
    return p


def build_event_update(
    db: Session, ctx: OrgContext, a: EventUpdateArgs, said: Said | None = None
) -> dict[str, Any]:
    p: dict[str, Any] = {"_kind": "update", "_open": {}, "_notes": [], "changes": {}}
    _resolve_into(db, ctx, p, "event", "event", a.event)
    c = p["changes"]
    for f in ("status", "venue", "city", "guest_count", "notes"):
        v = getattr(a, f)
        if v is not None:
            c[f] = v
    if a.date:
        dd = _iso(a.date) or parse_date(a.date, today_ist(), "future")
        if dd:
            c["start_date"] = dd.isoformat()
    if a.end_date and _iso(a.end_date):
        c["end_date"] = a.end_date
    if a.budget is not None:
        c["budget_paise"] = _event_money(p, "budget", a.budget, said)
    if a.contract_value is not None:
        c["contract_value_paise"] = _event_money(p, "contract", a.contract_value, said)
    return p


def build_budget(
    db: Session, ctx: OrgContext, a: BudgetArgs, said: Said | None = None
) -> dict[str, Any]:
    p: dict[str, Any] = {"_open": {}, "_notes": []}
    p["amount_paise"] = _event_money(p, "amount", a.amount, said) or None
    _resolve_into(db, ctx, p, "event", "event", a.event)
    _resolve_into(db, ctx, p, "category", "category", a.category, category_kind="expense")
    return p


def build_party(a: PartyArgs, vendor: bool) -> dict[str, Any]:
    p: dict[str, Any] = {"_open": {}, "_notes": [], "name": a.name.strip()}
    p["phone"], p["city"], p["notes"] = a.phone, a.city, a.notes
    if vendor:
        p["service_category"] = a.service_category or "other"
    return p


def build_correction(
    db: Session, ctx: OrgContext, a: CorrectionArgs, said: Said | None = None
) -> dict[str, Any]:
    t = get_in_org(db, Transaction, a.transaction_id, ctx, "Entry")
    p: dict[str, Any] = {
        "_open": {},
        "_notes": [],
        "transaction_id": str(t.id),
        "action": a.action,
        "reason": a.reason,
        "original": {
            "kind": t.kind,
            "amount_paise": t.amount_paise,
            "txn_date": t.txn_date.isoformat(),
            "description": t.description,
        },
    }
    if a.action == "correct":
        new = to_paise(a.amount)
        if said is not None and new != t.amount_paise:
            new = said.check_amount(p, "amount", new, t.amount_paise)
        p["amount_paise"] = new or t.amount_paise
        dd = _iso(a.date) or (parse_date(a.date, today_ist(), "past") if a.date else None)
        p["txn_date"] = (dd or t.txn_date).isoformat()
        p["payment_method"] = a.payment_method or t.payment_method
        p["description"] = a.description if a.description is not None else t.description
        p["category_id"] = str(t.category_id) if t.category_id else None
        p["event_id"] = str(t.event_id) if t.event_id else None
        if a.category:
            _resolve_into(db, ctx, p, "category", "category", a.category, category_kind=t.kind)
        if a.event:
            _resolve_into(db, ctx, p, "event", "event", a.event)
    return p


# ---------------------------------------------------------------- execution


def confirm_many(
    db: Session, ctx: OrgContext, items: list[tuple[uuid.UUID, int]]
) -> list[dict[str, Any]]:
    """Execute each (draft id, version) the user approved. One failure never undoes another."""
    outcomes: list[dict[str, Any]] = []
    for draft_id, version in items:
        try:
            d = get_own(db, ctx, draft_id, lock=True)
        except NotFound:
            outcomes.append({"id": str(draft_id), "status": "not_found", "saved": False})
            continue
        base = {"id": str(d.id), "kind": d.kind, "version": d.version}
        if d.status == "confirmed":
            outcomes.append(
                {
                    **base,
                    "status": "already_saved",
                    "saved": True,
                    "confirmed_version": d.confirmed_version,
                    "result": d.result,
                }
            )
            continue
        if d.status not in OPEN_DRAFT:
            outcomes.append({**base, "status": d.status, "saved": False})
            continue
        if d.version != version:
            outcomes.append(
                {
                    **base,
                    "status": "stale",
                    "saved": False,
                    "message": "This entry changed after you reviewed it. Please check it again.",
                }
            )
            continue
        refresh(db, ctx, d)
        if d.status != "ready":
            blocking = [i["message"] for i in d.issues if i["blocking"]]
            outcomes.append(
                {**base, "status": "needs_info", "saved": False, "message": "; ".join(blocking)}
            )
            continue
        try:
            with db.begin_nested():
                result = _execute(db, ctx, d)
        except AppError as e:
            d.error = e.message
            db.flush()
            outcomes.append({**base, "status": "failed", "saved": False, "message": e.message})
            continue
        d.status = "confirmed"
        d.confirmed_version = d.version
        d.confirmed_at = datetime.now(IST)
        d.result = result
        d.error = None
        db.flush()
        audit(db, ctx, "ai_confirm", d)
        outcomes.append({**base, "status": "saved", "saved": True, "result": result})
    return outcomes


def _need(ctx: OrgContext, perm: Permission) -> None:
    if not can(ctx, perm):
        raise Forbidden("Your role cannot make this change")


def _new_party(db: Session, ctx: OrgContext, p: dict[str, Any], party: str) -> None:
    name = p.get(f"new_{party}_name")
    if not name or p.get(f"{party}_id"):
        return
    _need(ctx, Permission.MANAGE_PARTIES)
    if party == "client":
        obj: Client | Vendor = parties_svc.create_client(db, ctx, ClientIn(name=name))
    else:
        vtype = matching.VENDOR_TYPE_OF_CATEGORY.get(
            _category_name(db, p.get("category_id")) or "", "other"
        )
        obj = parties_svc.create_vendor(db, ctx, VendorIn(name=name, service_category=vtype))
    p[f"{party}_id"] = str(obj.id)


def _category_name(db: Session, cid: str | None) -> str | None:
    if not cid:
        return None
    c = db.get(TransactionCategory, uuid.UUID(cid))
    return c.name if c else None


def _execute(db: Session, ctx: OrgContext, d: AiDraft) -> dict[str, Any]:
    _need(ctx, NEEDS[d.kind])
    p = dict(d.payload)
    if d.kind == "transaction":
        _new_party(db, ctx, p, "client")
        _new_party(db, ctx, p, "vendor")
        data = TxnIn(
            kind=p["kind"],
            status="confirmed",
            txn_date=date.fromisoformat(p["txn_date"]),
            due_date=_iso(p.get("due_date")),
            amount_paise=int(p["amount_paise"]),
            tax_paise=int(p.get("tax_paise") or 0),
            upfront_paid_paise=p.get("upfront_paid_paise"),
            category_id=_uuid(p.get("category_id")),
            event_id=_uuid(p.get("event_id")),
            client_id=_uuid(p.get("client_id")) if p["kind"] in _CLIENT_KINDS else None,
            vendor_id=_uuid(p.get("vendor_id")) if p["kind"] in _VENDOR_KINDS else None,
            money_account_id=_uuid(p.get("account_id")),
            to_money_account_id=_uuid(p.get("to_account_id")),
            payment_method=p.get("payment_method"),
            gstin=p.get("gstin"),
            invoice_number=p.get("invoice_number"),
            description=(p.get("description") or None),
            allocations=[
                AllocationIn(
                    target_txn_id=uuid.UUID(a["target_txn_id"]), amount_paise=a["amount_paise"]
                )
                for a in p.get("allocations", [])
            ],
        )
        source = "ai_receipt" if d.source == "receipt" else "ai"
        t, _ = txn_svc.create(
            db, ctx, data, idempotency_key=f"ai-{d.id}-v{d.version}", source=source
        )
        if d.document_id:
            doc = db.get(AiDocument, d.document_id)
            if doc and doc.org_id == ctx.org_id:
                doc.transaction_id = t.id
        d.payload = p
        return {"entity": "transaction", "id": str(t.id), "path": f"/transactions?open={t.id}"}
    if d.kind == "event_create":
        _new_party(db, ctx, p, "client")
        ev = events_svc.create(
            db,
            ctx,
            EventIn(
                name=p["name"],
                event_type=p.get("event_type") or "other",
                status=p.get("status") or "confirmed",
                client_id=_uuid(p.get("client_id")),
                start_date=_iso(p.get("start_date")),
                end_date=_iso(p.get("end_date")),
                venue=p.get("venue"),
                city=p.get("city"),
                guest_count=p.get("guest_count"),
                contract_value_paise=int(p.get("contract_value_paise") or 0),
                budget_paise=int(p.get("budget_paise") or 0),
                notes=p.get("notes"),
            ),
        )
        d.payload = p
        return {"entity": "event", "id": str(ev.id), "path": f"/events/{ev.id}"}
    if d.kind == "event_update":
        ev = get_in_org(db, Event, _uuid(p.get("event_id")), ctx, "Event")
        ch = dict(p.get("changes") or {})
        for k in ("start_date", "end_date"):
            if ch.get(k):
                ch[k] = _iso(ch[k])
        events_svc.update(db, ctx, ev, EventPatch(**ch))
        return {"entity": "event", "id": str(ev.id), "path": f"/events/{ev.id}"}
    if d.kind == "budget":
        ev = get_in_org(db, Event, _uuid(p.get("event_id")), ctx, "Event")
        lines = {
            b.category_id: b.amount_paise
            for b in db.scalars(select(EventBudget).where(EventBudget.event_id == ev.id)).all()
        }
        old_total = sum(lines.values())
        cid = _uuid(p.get("category_id"))
        assert cid is not None
        lines[cid] = int(p.get("amount_paise") or 0)
        events_svc.set_budgets(
            db,
            ctx,
            ev,
            [BudgetLineIn(category_id=k, amount_paise=v) for k, v in lines.items()],
            sync_total=ev.budget_paise in (0, old_total),
        )
        return {"entity": "event", "id": str(ev.id), "path": f"/events/{ev.id}"}
    if d.kind in ("client_create", "vendor_create"):
        if d.kind == "client_create":
            c = parties_svc.create_client(
                db, ctx, ClientIn(name=p["name"], phone=p.get("phone"), city=p.get("city"))
            )
            return {"entity": "client", "id": str(c.id), "path": f"/clients/{c.id}"}
        v = parties_svc.create_vendor(
            db,
            ctx,
            VendorIn(
                name=p["name"],
                phone=p.get("phone"),
                city=p.get("city"),
                service_category=p.get("service_category") or "other",
            ),
        )
        return {"entity": "vendor", "id": str(v.id), "path": f"/vendors/{v.id}"}
    if d.kind == "correction":
        t = get_in_org(db, Transaction, _uuid(p["transaction_id"]), ctx, "Entry")
        if p["action"] == "undo":
            txn_svc.reverse(db, ctx, t, p["reason"])
            return {"entity": "transaction", "id": str(t.id), "path": f"/transactions?open={t.id}"}
        _need(ctx, Permission.WRITE_TXN)
        allocs = txn_svc._load_allocations(db, t)
        data = TxnIn(
            kind=t.kind,
            status="confirmed",
            txn_date=_iso(p.get("txn_date")) or t.txn_date,
            due_date=t.due_date,
            amount_paise=int(p.get("amount_paise") or t.amount_paise),
            tax_paise=t.tax_paise,
            upfront_paid_paise=(
                None if t.upfront_paid_paise >= t.amount_paise else t.upfront_paid_paise
            ),
            category_id=_uuid(p.get("category_id")),
            event_id=_uuid(p.get("event_id")),
            client_id=t.client_id,
            vendor_id=t.vendor_id,
            money_account_id=t.money_account_id,
            to_money_account_id=t.to_money_account_id,
            payment_method=p.get("payment_method") or t.payment_method,
            description=p.get("description"),
            allocations=[
                AllocationIn(target_txn_id=a.target_txn_id, amount_paise=a.amount_paise)
                for a in allocs
            ]
            if int(p.get("amount_paise") or t.amount_paise) >= sum(a.amount_paise for a in allocs)
            else [],
        )
        new = txn_svc.correct(db, ctx, t, data, p["reason"])
        return {"entity": "transaction", "id": str(new.id), "path": f"/transactions?open={new.id}"}
    raise ValidationFailed(f"Unknown draft kind {d.kind}")  # pragma: no cover


_CLIENT_KINDS = {"income", "payment_in", "refund_out"}
_VENDOR_KINDS = {"expense", "payment_out", "refund_in"}


# ---------------------------------------------------------------- display


def names_for(db: Session, p: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for field, model in (
        ("event", Event),
        ("client", Client),
        ("vendor", Vendor),
        ("category", TransactionCategory),
        ("account", Account),
        ("to_account", Account),
    ):
        v = p.get(f"{field}_id")
        if v:
            obj = db.get(model, uuid.UUID(v))
            if obj is not None:
                out[field] = obj.name  # type: ignore[attr-defined]
        elif p.get(f"new_{field}_name"):
            out[field] = f"{p[f'new_{field}_name']} (new)"
    return out


def title(db: Session, d: AiDraft, names: dict[str, str] | None = None) -> str:
    p = d.payload
    names = names if names is not None else names_for(db, p)
    if d.kind == "transaction":
        bits = [SIMPLE_LABEL.get(p["kind"], p["kind"])]
        if p.get("amount_paise"):
            bits.append(inr(int(p["amount_paise"])))
        for f in ("category", "vendor", "client", "event"):
            if names.get(f):
                bits.append(names[f])
        return " · ".join(bits)
    if d.kind == "event_create":
        return f"New event · {p.get('name')}"
    if d.kind == "event_update":
        return f"Update event · {names.get('event', '?')}"
    if d.kind == "budget":
        amt = inr(int(p.get("amount_paise") or 0))
        return f"Budget · {names.get('event', '?')} · {names.get('category', '?')} {amt}"
    if d.kind == "client_create":
        return f"New client · {p.get('name')}"
    if d.kind == "vendor_create":
        return f"New vendor · {p.get('name')}"
    if d.kind == "correction":
        o = p.get("original", {})
        verb = "Undo" if p.get("action") == "undo" else "Correct"
        return f"{verb} · {o.get('description') or 'entry'} {inr(int(o.get('amount_paise') or 0))}"
    return d.kind


def public_payload(p: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in p.items() if not k.startswith("_") or k == "_kind"}


def for_model(db: Session, d: AiDraft) -> dict[str, Any]:
    """Compact view handed back to the LLM (ids are short-lived references)."""
    names = names_for(db, d.payload)
    return {
        "draft_id": str(d.id),
        "version": d.version,
        "status": d.status,
        "summary": title(db, d, names),
        "date": d.payload.get("txn_date") or d.payload.get("start_date"),
        "payment_method": d.payload.get("payment_method"),
        "questions": [i["message"] for i in d.issues if i["blocking"]],
        "notes": [i["message"] for i in d.issues if not i["blocking"]],
        "choices": {
            i["field"]: [c["name"] for c in i.get("candidates", [])][:5]
            for i in d.issues
            if i["blocking"] and i.get("candidates")
        },
    }
