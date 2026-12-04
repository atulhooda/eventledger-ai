"""Business transactions -> journal postings. See PLAN.md §2 for the posting table."""

import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.dates import IST, today_ist
from app.core.errors import Conflict, ValidationFailed
from app.models import (
    Account,
    Client,
    Event,
    PaymentAllocation,
    Transaction,
    TransactionCategory,
    Vendor,
)
from app.schemas.transactions import AllocationIn, AllocationOut, TxnIn, TxnOut, TxnPatch
from app.services import ledger
from app.services.common import audit, get_in_org, snapshot
from app.services.ledger import EntrySpec, Line

SETTLEABLE = {"expense", "income"}
# payment kind -> (kind of bill it settles, party field)
SETTLES = {
    "payment_in": ("income", "client_id"),
    "advance_adjust_in": ("income", "client_id"),
    "payment_out": ("expense", "vendor_id"),
    "advance_adjust_out": ("expense", "vendor_id"),
}
KIND_LABEL = {
    "expense": "Expense",
    "income": "Income",
    "payment_in": "Payment received",
    "payment_out": "Payment made",
    "advance_adjust_in": "Client advance adjusted",
    "advance_adjust_out": "Vendor advance adjusted",
    "transfer": "Transfer",
    "refund_out": "Refund to client",
    "refund_in": "Refund from vendor",
    "opening_balance": "Opening balance",
}


# ---------------------------------------------------------------- helpers


def _default_money_account(db: Session, ctx: OrgContext, method: str | None) -> uuid.UUID:
    key = "cash" if method in (None, "cash") else "bank"
    return ledger.system_account(db, ctx.org_id, key).id


def settled_map(db: Session, txn_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Sum of allocations from *confirmed* payments for each target transaction."""
    if not txn_ids:
        return {}
    rows = db.execute(
        select(PaymentAllocation.target_txn_id, func.sum(PaymentAllocation.amount_paise))
        .join(Transaction, Transaction.id == PaymentAllocation.payment_txn_id)
        .where(PaymentAllocation.target_txn_id.in_(txn_ids), Transaction.status == "confirmed")
        .group_by(PaymentAllocation.target_txn_id)
    ).all()
    return {r[0]: int(r[1]) for r in rows}


def _req(account_id: uuid.UUID | None) -> uuid.UUID:
    if account_id is None:  # validated before posting; defensive
        raise ValidationFailed("Choose the cash or bank account")
    return account_id


def outstanding(db: Session, txn: Transaction) -> int:
    if txn.kind not in SETTLEABLE or txn.status != "confirmed":
        return 0
    return txn.amount_paise - txn.upfront_paid_paise - settled_map(db, [txn.id]).get(txn.id, 0)


def _ref(db: Session, ctx: OrgContext, model: type, obj_id: uuid.UUID | None, label: str) -> Any:
    return get_in_org(db, model, obj_id, ctx, label) if obj_id else None


def _check_refs(db: Session, ctx: OrgContext, t: Transaction) -> None:
    """All referenced ids must exist inside the caller's org."""
    cat = _ref(db, ctx, TransactionCategory, t.category_id, "Category")
    if cat is not None:
        want = "expense" if t.kind == "expense" else "income" if t.kind == "income" else None
        if want is None or cat.kind != want:
            raise ValidationFailed(f"Category '{cat.name}' cannot be used for {t.kind}")
    _ref(db, ctx, Event, t.event_id, "Event")
    _ref(db, ctx, Client, t.client_id, "Client")
    _ref(db, ctx, Vendor, t.vendor_id, "Vendor")
    for aid in (t.money_account_id, t.to_money_account_id):
        if aid:
            ledger.money_account(db, ctx, aid)


def _narration(db: Session, t: Transaction) -> str:
    parts = [KIND_LABEL[t.kind]]
    if t.category_id:
        cat = db.get(TransactionCategory, t.category_id)
        parts.append(cat.name if cat else "")
    for model, fid in ((Event, t.event_id), (Vendor, t.vendor_id), (Client, t.client_id)):
        if fid:
            obj = db.get(model, fid)
            if obj is not None:
                parts.append(str(getattr(obj, "name", "")))
    if t.description:
        parts.append(t.description)
    if t.payment_method:
        parts.append(f"via {t.payment_method.replace('_', ' ')}")
    return " · ".join(p for p in parts if p)


# ---------------------------------------------------------------- validation


def _load_allocations(db: Session, t: Transaction) -> list[PaymentAllocation]:
    return list(
        db.scalars(select(PaymentAllocation).where(PaymentAllocation.payment_txn_id == t.id)).all()
    )


def _validate_for_confirm(
    db: Session, ctx: OrgContext, t: Transaction, allocs: list[PaymentAllocation]
) -> dict[uuid.UUID, Transaction]:
    """Raise ValidationFailed with a plain-language message if `t` cannot be posted.
    Returns the (row-locked) allocation targets."""
    k = t.kind
    _check_refs(db, ctx, t)
    if k in SETTLEABLE:
        if not t.category_id:
            raise ValidationFailed("Choose a category")
        if t.upfront_paid_paise > t.amount_paise:
            raise ValidationFailed("Paid amount cannot be more than the total")
        if t.upfront_paid_paise and not t.money_account_id:
            raise ValidationFailed("Choose how it was paid (cash or bank)")
        credit_part = t.amount_paise - t.upfront_paid_paise
        if credit_part and k == "expense" and not t.vendor_id:
            raise ValidationFailed("Who do we owe? Choose the vendor for the unpaid amount")
        if credit_part and k == "income" and not t.client_id:
            raise ValidationFailed("Who owes us? Choose the client for the amount not received")
        if t.tax_paise > t.amount_paise:
            raise ValidationFailed("Tax cannot be more than the total")
        if allocs:
            raise ValidationFailed("Expenses and income cannot carry allocations")
    elif k in SETTLES:
        party_field = SETTLES[k][1]
        if not getattr(t, party_field):
            raise ValidationFailed(
                "Choose the client" if party_field == "client_id" else "Choose the vendor"
            )
        if k.startswith("payment") and not t.money_account_id:
            raise ValidationFailed("Choose the cash or bank account")
    elif k == "transfer":
        if not t.money_account_id or not t.to_money_account_id:
            raise ValidationFailed("Choose both the 'from' and 'to' accounts")
        if t.money_account_id == t.to_money_account_id:
            raise ValidationFailed("'From' and 'to' accounts must be different")
    elif k in ("refund_out", "refund_in"):
        if k == "refund_out" and not t.client_id:
            raise ValidationFailed("Choose the client being refunded")
        if k == "refund_in" and not t.vendor_id:
            raise ValidationFailed("Choose the vendor who is refunding")
        if not t.money_account_id:
            raise ValidationFailed("Choose the cash or bank account")
    elif k == "opening_balance" and not t.money_account_id:
        raise ValidationFailed("Choose the cash or bank account")

    if k not in SETTLES and allocs:
        raise ValidationFailed("Only payments can be allocated against bills")

    targets: dict[uuid.UUID, Transaction] = {}
    if k in SETTLES:
        target_kind, party_field = SETTLES[k]
        ids = [a.target_txn_id for a in allocs]
        if len(set(ids)) != len(ids):
            raise ValidationFailed("The same bill appears twice in allocations")
        if ids:
            rows = db.scalars(
                select(Transaction).where(Transaction.id.in_(ids)).with_for_update()
            ).all()
            targets = {r.id: r for r in rows}
        already = settled_map(db, ids)
        total = 0
        for a in allocs:
            tgt = targets.get(a.target_txn_id)
            if tgt is None or tgt.org_id != ctx.org_id:
                raise ValidationFailed("Allocated bill not found")
            if tgt.kind != target_kind or tgt.status != "confirmed":
                raise ValidationFailed("Payments can only settle confirmed bills of the right type")
            if getattr(tgt, party_field) != getattr(t, party_field):
                raise ValidationFailed("That bill belongs to a different party")
            due = tgt.amount_paise - tgt.upfront_paid_paise - already.get(tgt.id, 0)
            if a.amount_paise > due:
                raise ValidationFailed(
                    f"Allocation exceeds the outstanding amount ({due} paise) on that bill"
                )
            total += a.amount_paise
        if total > t.amount_paise:
            raise ValidationFailed("Allocations add up to more than the payment")
        if k.startswith("advance_adjust"):
            if total != t.amount_paise:
                raise ValidationFailed("An advance adjustment must be fully allocated to bills")
            avail = (
                ledger.client_advance_balance(db, ctx.org_id, t.client_id)
                if k == "advance_adjust_in"
                else ledger.vendor_advance_balance(db, ctx.org_id, t.vendor_id)
            )
            if t.amount_paise > avail:
                raise ValidationFailed(f"Only {avail} paise of advance is available to adjust")
    if k == "refund_out":
        avail = ledger.client_advance_balance(db, ctx.org_id, t.client_id)
        if t.amount_paise > avail:
            raise ValidationFailed(f"The client only has {avail} paise of advance to refund")
    if k == "refund_in":
        avail = ledger.vendor_advance_balance(db, ctx.org_id, t.vendor_id)
        if t.amount_paise > avail:
            raise ValidationFailed(f"The vendor only holds {avail} paise of our advance")
    return targets


# ---------------------------------------------------------------- posting rules


def build_entry(
    db: Session,
    ctx: OrgContext,
    t: Transaction,
    allocs: list[PaymentAllocation],
    targets: dict[uuid.UUID, Transaction],
) -> EntrySpec:
    org = ctx.org_id
    sk = lambda key: ledger.system_account(db, org, key).id  # noqa: E731
    dims: dict[str, Any] = {
        "event_id": t.event_id,
        "client_id": t.client_id,
        "vendor_id": t.vendor_id,
    }
    lines: list[Line] = []
    k = t.kind
    amt = t.amount_paise

    if k in SETTLEABLE:
        cat = db.get(TransactionCategory, t.category_id)
        assert cat is not None
        net = amt - t.tax_paise
        credit_part = amt - t.upfront_paid_paise
        if k == "expense":
            lines.append(Line(cat.account_id, debit=net, **dims))
            if t.tax_paise:
                lines.append(Line(sk("gst_input"), debit=t.tax_paise, **dims))
            if t.upfront_paid_paise:
                lines.append(Line(_req(t.money_account_id), credit=t.upfront_paid_paise, **dims))
            if credit_part:
                lines.append(Line(sk("ap"), credit=credit_part, **dims))
            vtype = "payment" if not credit_part else "purchase"
        else:
            if t.upfront_paid_paise:
                lines.append(Line(_req(t.money_account_id), debit=t.upfront_paid_paise, **dims))
            if credit_part:
                lines.append(Line(sk("ar"), debit=credit_part, **dims))
            lines.append(Line(cat.account_id, credit=net, **dims))
            if t.tax_paise:
                lines.append(Line(sk("gst_output"), credit=t.tax_paise, **dims))
            vtype = "receipt" if not credit_part else "sales"

    elif k in SETTLES:
        incoming = k.endswith("_in")
        control = sk("ar") if incoming else sk("ap")
        advance = sk("client_advances") if incoming else sk("vendor_advances")
        allocated = 0
        for a in allocs:
            tgt = targets[a.target_txn_id]
            tdims = {**dims, "event_id": tgt.event_id}
            # settle the bill's control-account balance, tagged with the bill's event
            lines.append(
                Line(control, credit=a.amount_paise, **tdims)
                if incoming
                else Line(control, debit=a.amount_paise, **tdims)
            )
            if k.startswith("advance_adjust"):
                lines.append(
                    Line(advance, debit=a.amount_paise, **tdims)
                    if incoming
                    else Line(advance, credit=a.amount_paise, **tdims)
                )
            allocated += a.amount_paise
        if k.startswith("payment"):
            rest = amt - allocated
            if rest:  # unallocated money = advance, never revenue/expense
                lines.append(
                    Line(advance, credit=rest, **dims)
                    if incoming
                    else Line(advance, debit=rest, **dims)
                )
            lines.append(
                Line(_req(t.money_account_id), debit=amt, **dims)
                if incoming
                else Line(_req(t.money_account_id), credit=amt, **dims)
            )
            vtype = "receipt" if incoming else "payment"
        else:
            vtype = "journal"

    elif k == "transfer":
        lines = [
            Line(_req(t.to_money_account_id), debit=amt),
            Line(_req(t.money_account_id), credit=amt),
        ]
        vtype = "contra"
    elif k == "refund_out":
        lines = [
            Line(sk("client_advances"), debit=amt, **dims),
            Line(_req(t.money_account_id), credit=amt, **dims),
        ]
        vtype = "payment"
    elif k == "refund_in":
        lines = [
            Line(_req(t.money_account_id), debit=amt, **dims),
            Line(sk("vendor_advances"), credit=amt, **dims),
        ]
        vtype = "receipt"
    elif k == "opening_balance":
        lines = [Line(_req(t.money_account_id), debit=amt), Line(sk("opening_equity"), credit=amt)]
        vtype = "journal"
    else:  # pragma: no cover
        raise ValidationFailed(f"Unsupported kind {k}")

    return EntrySpec(
        entry_date=t.txn_date, voucher_type=vtype, narration=_narration(db, t), lines=lines
    )


# ---------------------------------------------------------------- commands


def _apply_defaults(db: Session, ctx: OrgContext, t: Transaction) -> None:
    if (
        t.kind in ("payment_in", "payment_out", "refund_in", "refund_out", "opening_balance")
        and not t.money_account_id
    ):
        t.money_account_id = _default_money_account(db, ctx, t.payment_method)
    if t.kind in SETTLEABLE and t.upfront_paid_paise and not t.money_account_id:
        t.money_account_id = _default_money_account(db, ctx, t.payment_method)


def _set_allocations(
    db: Session, ctx: OrgContext, t: Transaction, allocs: list[AllocationIn]
) -> None:
    for old in _load_allocations(db, t):
        db.delete(old)
    db.flush()
    for a in allocs:
        db.add(
            PaymentAllocation(
                org_id=ctx.org_id,
                payment_txn_id=t.id,
                target_txn_id=a.target_txn_id,
                amount_paise=a.amount_paise,
            )
        )
    db.flush()


def find_duplicates(db: Session, ctx: OrgContext, t: Transaction) -> list[uuid.UUID]:
    """Non-blocking warning: same kind & amount within ±3 days and same party/category."""
    same_party = []
    for col, val in (
        (Transaction.vendor_id, t.vendor_id),
        (Transaction.client_id, t.client_id),
        (Transaction.category_id, t.category_id),
    ):
        if val:
            same_party.append(col == val)
    q = select(Transaction.id).where(
        Transaction.org_id == ctx.org_id,
        Transaction.id != t.id,
        Transaction.kind == t.kind,
        Transaction.amount_paise == t.amount_paise,
        Transaction.status != "reversed",
        Transaction.txn_date.between(
            t.txn_date - timedelta(days=3), t.txn_date + timedelta(days=3)
        ),
    )
    if same_party:
        q = q.where(or_(*same_party))
    return list(db.scalars(q.limit(5)).all())


def create(
    db: Session,
    ctx: OrgContext,
    data: TxnIn,
    idempotency_key: str | None = None,
    source: str = "manual",
) -> tuple[Transaction, bool]:
    """Returns (transaction, created). Replaying an idempotency key returns the original."""
    if idempotency_key:
        existing = db.scalar(
            select(Transaction).where(
                Transaction.org_id == ctx.org_id, Transaction.idempotency_key == idempotency_key
            )
        )
        if existing:
            return existing, False

    fields = data.model_dump(exclude={"allocations", "status"})
    if fields["upfront_paid_paise"] is None:
        fields["upfront_paid_paise"] = data.amount_paise if data.kind in SETTLEABLE else 0
    if data.kind not in SETTLEABLE:
        fields["upfront_paid_paise"] = 0
    if fields["txn_date"] is None:
        fields["txn_date"] = today_ist()
    t = Transaction(
        org_id=ctx.org_id,
        status="draft",
        source=source,
        idempotency_key=idempotency_key,
        created_by=ctx.user_id,
        **fields,
    )
    if t.upfront_paid_paise > t.amount_paise:
        raise ValidationFailed("Paid amount cannot be more than the total")
    _check_refs(db, ctx, t)
    _apply_defaults(db, ctx, t)
    db.add(t)
    db.flush()
    _set_allocations(db, ctx, t, data.allocations)
    audit(db, ctx, "create", t)
    if data.status == "confirmed":
        confirm(db, ctx, t)
    return t, True


def confirm(db: Session, ctx: OrgContext, t: Transaction) -> Transaction:
    if t.status != "draft":
        raise Conflict("Only drafts can be confirmed")
    _apply_defaults(db, ctx, t)
    allocs = _load_allocations(db, t)
    targets = _validate_for_confirm(db, ctx, t, allocs)
    entry = ledger.post_entry(db, ctx, build_entry(db, ctx, t, allocs, targets), source_txn_id=t.id)
    before = snapshot(t)
    t.journal_entry_id = entry.id
    t.status = "confirmed"
    t.confirmed_by = ctx.user_id
    t.confirmed_at = datetime.now(IST)
    db.flush()
    audit(db, ctx, "confirm", t, before)
    return t


def update_draft(db: Session, ctx: OrgContext, t: Transaction, patch: TxnPatch) -> Transaction:
    if t.status != "draft":
        raise Conflict("Confirmed entries cannot be edited. Use 'Correct' to fix them.")
    before = snapshot(t)
    changes = patch.model_dump(exclude_unset=True, exclude={"allocations"})
    for k, v in changes.items():
        setattr(t, k, v)
    if t.kind not in SETTLEABLE:
        t.upfront_paid_paise = 0
    if t.upfront_paid_paise > t.amount_paise or t.tax_paise > t.amount_paise:
        raise ValidationFailed("Paid amount and tax cannot exceed the total")
    _check_refs(db, ctx, t)
    if patch.allocations is not None:
        _set_allocations(db, ctx, t, patch.allocations)
    db.flush()
    audit(db, ctx, "update", t, before)
    return t


def delete_draft(db: Session, ctx: OrgContext, t: Transaction) -> None:
    if t.status != "draft":
        raise Conflict("Only drafts can be deleted. Confirmed entries must be reversed.")
    for a in _load_allocations(db, t):
        db.delete(a)
    audit(db, ctx, "delete", t, snapshot(t))
    db.delete(t)
    db.flush()


def reverse(
    db: Session, ctx: OrgContext, t: Transaction, reason: str, on: date | None = None
) -> Transaction:
    if t.status != "confirmed" or t.journal_entry_id is None:
        raise Conflict("Only confirmed entries can be reversed")
    if t.kind in SETTLEABLE and settled_map(db, [t.id]).get(t.id, 0) > 0:
        raise Conflict("Payments have been recorded against this bill. Reverse those first.")
    # Reversing a payment re-opens the bills it settled; its unallocated part must still be
    # sitting in the advance account (not already used or refunded).
    if t.kind == "payment_in" and t.client_id:
        unalloc = t.amount_paise - sum(a.amount_paise for a in _load_allocations(db, t))
        if unalloc > ledger.client_advance_balance(db, ctx.org_id, t.client_id):
            raise Conflict(
                "Part of this advance was already used or refunded. Reverse those entries first."
            )
    if t.kind == "payment_out" and t.vendor_id:
        unalloc = t.amount_paise - sum(a.amount_paise for a in _load_allocations(db, t))
        if unalloc > ledger.vendor_advance_balance(db, ctx.org_id, t.vendor_id):
            raise Conflict(
                "Part of this vendor advance was already used. Reverse those entries first."
            )
    before = snapshot(t)
    rev = ledger.reverse_entry(db, ctx, t.journal_entry_id, on or today_ist(), reason)
    t.status = "reversed"
    t.reversal_entry_id = rev.id
    t.reversal_reason = reason
    t.reversed_at = datetime.now(IST)
    db.flush()
    audit(db, ctx, "reverse", t, before)
    return t


def correct(db: Session, ctx: OrgContext, t: Transaction, data: TxnIn, reason: str) -> Transaction:
    """Fix a confirmed entry: auditable reversal + a new confirmed entry linked to it."""
    if data.kind != t.kind:
        raise ValidationFailed("A correction must keep the same type")
    reverse(db, ctx, t, f"Corrected: {reason}")
    new, _ = create(db, ctx, data, source=t.source)
    new.corrects_id = t.id
    db.flush()
    return new


# ---------------------------------------------------------------- queries


def list_query(
    ctx: OrgContext,
    *,
    kind: list[str] | None = None,
    status: str | None = None,
    event_id: uuid.UUID | None = None,
    client_id: uuid.UUID | None = None,
    vendor_id: uuid.UUID | None = None,
    category_id: uuid.UUID | None = None,
    money_account_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    q: str | None = None,
    min_paise: int | None = None,
    max_paise: int | None = None,
) -> Select[Any]:
    stmt = select(Transaction).where(Transaction.org_id == ctx.org_id)
    if kind:
        stmt = stmt.where(Transaction.kind.in_(kind))
    if status:
        stmt = stmt.where(Transaction.status == status)
    for col, val in (
        (Transaction.event_id, event_id),
        (Transaction.client_id, client_id),
        (Transaction.vendor_id, vendor_id),
        (Transaction.category_id, category_id),
    ):
        if val:
            stmt = stmt.where(col == val)
    if money_account_id:
        stmt = stmt.where(
            or_(
                Transaction.money_account_id == money_account_id,
                Transaction.to_money_account_id == money_account_id,
            )
        )
    if date_from:
        stmt = stmt.where(Transaction.txn_date >= date_from)
    if date_to:
        stmt = stmt.where(Transaction.txn_date <= date_to)
    if min_paise is not None:
        stmt = stmt.where(Transaction.amount_paise >= min_paise)
    if max_paise is not None:
        stmt = stmt.where(Transaction.amount_paise <= max_paise)
    if q:
        like = f"%{q.strip()}%"
        stmt = (
            stmt.outerjoin(Vendor, Vendor.id == Transaction.vendor_id)
            .outerjoin(Client, Client.id == Transaction.client_id)
            .outerjoin(Event, Event.id == Transaction.event_id)
            .outerjoin(TransactionCategory, TransactionCategory.id == Transaction.category_id)
            .where(
                or_(
                    Transaction.description.ilike(like),
                    Transaction.notes.ilike(like),
                    Transaction.reference.ilike(like),
                    Transaction.invoice_number.ilike(like),
                    Vendor.name.ilike(like),
                    Client.name.ilike(like),
                    Event.name.ilike(like),
                    TransactionCategory.name.ilike(like),
                )
            )
        )
    return stmt


def to_out(db: Session, txns: list[Transaction]) -> list[TxnOut]:
    """Serialise with display names and settlement status, in a fixed number of queries."""
    if not txns:
        return []
    ids = [t.id for t in txns]

    def names(model: type, attr: str) -> dict[uuid.UUID, str]:
        keys = {getattr(t, attr) for t in txns if getattr(t, attr)}
        if not keys:
            return {}
        return dict(db.execute(select(model.id, model.name).where(model.id.in_(keys))).all())  # type: ignore[attr-defined]

    cats = names(TransactionCategory, "category_id")
    events = names(Event, "event_id")
    clients = names(Client, "client_id")
    vendors = names(Vendor, "vendor_id")
    acct_ids = {a for t in txns for a in (t.money_account_id, t.to_money_account_id) if a}
    accts = (
        dict(db.execute(select(Account.id, Account.name).where(Account.id.in_(acct_ids))).all())
        if acct_ids
        else {}
    )
    settled = settled_map(db, ids)
    allocs: dict[uuid.UUID, list[PaymentAllocation]] = defaultdict(list)
    for a in db.scalars(
        select(PaymentAllocation).where(
            or_(PaymentAllocation.payment_txn_id.in_(ids), PaymentAllocation.target_txn_id.in_(ids))
        )
    ).all():
        if a.payment_txn_id in ids:
            allocs[a.payment_txn_id].append(a)
        if a.target_txn_id in ids and a.target_txn_id != a.payment_txn_id:
            allocs[a.target_txn_id].append(a)

    out = []
    for t in txns:
        o = TxnOut.model_validate(t)
        o.category_name = cats.get(t.category_id) if t.category_id else None
        o.event_name = events.get(t.event_id) if t.event_id else None
        o.client_name = clients.get(t.client_id) if t.client_id else None
        o.vendor_name = vendors.get(t.vendor_id) if t.vendor_id else None
        o.money_account_name = accts.get(t.money_account_id) if t.money_account_id else None
        o.to_money_account_name = (
            accts.get(t.to_money_account_id) if t.to_money_account_id else None
        )
        if t.kind in SETTLEABLE:
            s = t.upfront_paid_paise + settled.get(t.id, 0)
            o.settled_paise = s
            o.outstanding_paise = t.amount_paise - s if t.status == "confirmed" else None
        o.allocations = [AllocationOut.model_validate(a) for a in allocs.get(t.id, [])]
        out.append(o)
    return out


def open_bills(
    db: Session,
    ctx: OrgContext,
    *,
    kind: str,
    client_id: uuid.UUID | None = None,
    vendor_id: uuid.UUID | None = None,
) -> list[TxnOut]:
    """Confirmed expense/income records that still have an outstanding balance."""
    stmt = select(Transaction).where(
        Transaction.org_id == ctx.org_id,
        Transaction.kind == kind,
        Transaction.status == "confirmed",
        Transaction.upfront_paid_paise < Transaction.amount_paise,
    )
    if client_id:
        stmt = stmt.where(Transaction.client_id == client_id)
    if vendor_id:
        stmt = stmt.where(Transaction.vendor_id == vendor_id)
    rows = list(
        db.scalars(stmt.order_by(Transaction.due_date.nulls_last(), Transaction.txn_date)).all()
    )
    return [o for o in to_out(db, rows) if (o.outstanding_paise or 0) > 0]


def sum_query(stmt: Select[Any]) -> Select[Any]:
    sub = stmt.subquery()
    return select(func.coalesce(func.sum(sub.c.amount_paise), 0))
