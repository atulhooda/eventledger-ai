"""Clients (light CRM) and vendors, with balances and statements from the ledger."""

import uuid
from collections import defaultdict
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.errors import Conflict
from app.models import (
    Account,
    Client,
    ClientDocument,
    Event,
    JournalEntry,
    JournalLine,
    Transaction,
    Vendor,
)
from app.schemas.core import ClientIn, ClientOut, Statement, StatementRow, VendorIn, VendorOut
from app.services.common import audit, snapshot
from app.services.transactions import KIND_LABEL


def _party_balances(
    db: Session, org_id: uuid.UUID, col: Any, ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[str, int]]:
    if not ids:
        return {}
    rows = db.execute(
        select(
            col,
            Account.type,
            Account.system_key,
            func.sum(JournalLine.debit_paise),
            func.sum(JournalLine.credit_paise),
        )
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalLine.org_id == org_id, col.in_(ids))
        .group_by(col, Account.type, Account.system_key)
    ).all()
    out: dict[uuid.UUID, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for pid, atype, key, dr, cr in rows:
        dr, cr = int(dr or 0), int(cr or 0)
        o = out[pid]
        if key == "ar":
            o["receivable"] += dr - cr
        elif key == "ap":
            o["payable"] += cr - dr
        elif key == "client_advances":
            o["client_adv"] += cr - dr
        elif key == "vendor_advances":
            o["vendor_adv"] += dr - cr
        elif atype == "income":
            o["revenue"] += cr - dr
        elif atype == "expense":
            o["expense"] += dr - cr
    return out


def _event_counts(
    db: Session, org_id: uuid.UUID, col: Any, ids: list[uuid.UUID]
) -> dict[uuid.UUID, int]:
    if not ids:
        return {}
    if col is Event.client_id:
        q = (
            select(Event.client_id, func.count())
            .where(Event.org_id == org_id, Event.client_id.in_(ids))
            .group_by(Event.client_id)
        )
    else:
        q = (
            select(Transaction.vendor_id, func.count(func.distinct(Transaction.event_id)))
            .where(
                Transaction.org_id == org_id,
                Transaction.vendor_id.in_(ids),
                Transaction.event_id.is_not(None),
                Transaction.status == "confirmed",
            )
            .group_by(Transaction.vendor_id)
        )
    return {r[0]: int(r[1]) for r in db.execute(q).all()}


def clients_out(db: Session, ctx: OrgContext, clients: list[Client]) -> list[ClientOut]:
    ids = [c.id for c in clients]
    bal = _party_balances(db, ctx.org_id, JournalLine.client_id, ids)
    counts = _event_counts(db, ctx.org_id, Event.client_id, ids)
    out = []
    for c in clients:
        o = ClientOut.model_validate(c)
        b = bal.get(c.id, {})
        o.receivable_paise = b.get("receivable", 0)
        o.advance_paise = b.get("client_adv", 0)
        o.total_business_paise = b.get("revenue", 0)
        o.event_count = counts.get(c.id, 0)
        out.append(o)
    return out


def vendors_out(db: Session, ctx: OrgContext, vendors: list[Vendor]) -> list[VendorOut]:
    ids = [v.id for v in vendors]
    bal = _party_balances(db, ctx.org_id, JournalLine.vendor_id, ids)
    counts = _event_counts(db, ctx.org_id, Transaction.vendor_id, ids)
    out = []
    for v in vendors:
        o = VendorOut.model_validate(v)
        b = bal.get(v.id, {})
        o.payable_paise = b.get("payable", 0)
        o.advance_paise = b.get("vendor_adv", 0)
        o.total_spent_paise = b.get("expense", 0)
        o.event_count = counts.get(v.id, 0)
        out.append(o)
    return out


def search_filter(model: Any, q: str | None) -> Any:
    if not q:
        return True
    like = f"%{q.strip()}%"
    conds = [
        model.name.ilike(like),
        model.phone.ilike(like),
        model.email.ilike(like),
        func.array_to_string(model.aliases, " ").ilike(like),
    ]
    return or_(*conds)


def create_client(db: Session, ctx: OrgContext, body: ClientIn) -> Client:
    c = Client(org_id=ctx.org_id, **body.model_dump())
    db.add(c)
    db.flush()
    audit(db, ctx, "create", c)
    return c


def create_vendor(db: Session, ctx: OrgContext, body: VendorIn) -> Vendor:
    v = Vendor(org_id=ctx.org_id, **body.model_dump())
    db.add(v)
    db.flush()
    audit(db, ctx, "create", v)
    return v


def delete_party(db: Session, ctx: OrgContext, obj: Client | Vendor) -> None:
    col = Transaction.client_id if isinstance(obj, Client) else Transaction.vendor_id
    used = db.scalar(select(func.count()).select_from(Transaction).where(col == obj.id))
    if isinstance(obj, Client):
        used = (used or 0) + (
            db.scalar(select(func.count()).select_from(Event).where(Event.client_id == obj.id)) or 0
        )
        used += (
            db.scalar(
                select(func.count())
                .select_from(ClientDocument)
                .where(ClientDocument.client_id == obj.id)
            )
            or 0
        )
    if used:
        raise Conflict("This record has history. Archive it instead of deleting.")
    audit(db, ctx, "delete", obj, snapshot(obj))
    db.delete(obj)
    db.flush()


# Effect of each transaction kind on a party statement: (charged, settled) multipliers.
# Client: charged = billed to client / refund paid back; settled = money received.
# Vendor: charged = billed to us / refund received back; settled = money paid.
_CLIENT_EFFECT = {
    "income": ("amount", "upfront"),
    "payment_in": (None, "amount"),
    "refund_out": ("amount", None),
}
_VENDOR_EFFECT = {
    "expense": ("amount", "upfront"),
    "payment_out": (None, "amount"),
    "refund_in": ("amount", None),
}


def statement(db: Session, ctx: OrgContext, party: Client | Vendor) -> Statement:
    is_client = isinstance(party, Client)
    effect = _CLIENT_EFFECT if is_client else _VENDOR_EFFECT
    col = Transaction.client_id if is_client else Transaction.vendor_id
    txns = db.scalars(
        select(Transaction).where(
            Transaction.org_id == ctx.org_id,
            col == party.id,
            Transaction.status.in_(("confirmed", "reversed")),
            Transaction.kind.in_(effect.keys()),
        )
    ).all()
    ev_names = dict(
        db.execute(select(Event.id, Event.name).where(Event.org_id == ctx.org_id)).all()
    )
    rev_ids = [t.reversal_entry_id for t in txns if t.reversal_entry_id]
    rev_dates = (
        dict(
            db.execute(
                select(JournalEntry.id, JournalEntry.entry_date).where(JournalEntry.id.in_(rev_ids))
            ).all()
        )
        if rev_ids
        else {}
    )

    def val(t: Transaction, which: str | None) -> int:
        if which == "amount":
            return t.amount_paise
        if which == "upfront":
            return t.upfront_paid_paise
        return 0

    raw: list[tuple[Any, int, StatementRow]] = []
    for t in txns:
        ch_k, st_k = effect[t.kind]
        desc = t.description or KIND_LABEL[t.kind]
        base = dict(
            txn_id=t.id,
            kind=t.kind,
            event_name=ev_names.get(t.event_id) if t.event_id else None,
            balance_paise=0,
        )
        ch, st = val(t, ch_k), val(t, st_k)
        raw.append(
            (
                t.txn_date,
                0,
                StatementRow(
                    date=t.txn_date, description=desc, charged_paise=ch, settled_paise=st, **base
                ),
            )
        )
        if t.status == "reversed" and t.reversal_entry_id:
            d = rev_dates[t.reversal_entry_id]
            raw.append(
                (
                    d,
                    1,
                    StatementRow(
                        date=d,
                        description=f"Reversed: {desc}",
                        charged_paise=-ch,
                        settled_paise=-st,
                        is_reversal=True,
                        **base,
                    ),
                )
            )
    raw.sort(key=lambda r: (r[0], r[1]))
    bal = tc = ts = 0
    rows = []
    for _, _, row in raw:
        tc += row.charged_paise
        ts += row.settled_paise
        bal += row.charged_paise - row.settled_paise
        row.balance_paise = bal
        rows.append(row)
    return Statement(
        party_id=party.id,
        party_name=party.name,
        rows=rows,
        total_charged_paise=tc,
        total_settled_paise=ts,
        balance_paise=bal,
    )
