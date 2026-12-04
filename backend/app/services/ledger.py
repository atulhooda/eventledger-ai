"""Double-entry ledger. The ONLY place journal entries are created.

Invariants (also enforced by DB triggers/constraints):
- every entry has >= 2 lines, each line has exactly one non-zero side, totals balance;
- entries are immutable; corrections are mirror-image reversal entries.
"""

import uuid
from dataclasses import dataclass, field
from datetime import date

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.models import Account, JournalEntry, JournalLine


@dataclass
class Line:
    account_id: uuid.UUID
    debit: int = 0
    credit: int = 0
    event_id: uuid.UUID | None = None
    client_id: uuid.UUID | None = None
    vendor_id: uuid.UUID | None = None
    memo: str | None = None


@dataclass
class EntrySpec:
    entry_date: date
    voucher_type: str
    narration: str
    lines: list[Line] = field(default_factory=list)


def system_account(db: Session, org_id: uuid.UUID, key: str) -> Account:
    acct = db.scalar(select(Account).where(Account.org_id == org_id, Account.system_key == key))
    if acct is None:
        raise NotFound(f"System account '{key}' is missing for this business")
    return acct


def money_account(db: Session, ctx: OrgContext, account_id: uuid.UUID | None) -> Account:
    acct = db.get(Account, account_id) if account_id else None
    if acct is None or acct.org_id != ctx.org_id or not acct.is_money_account:
        raise ValidationFailed("Choose a valid cash or bank account")
    if not acct.is_active:
        raise ValidationFailed(f"'{acct.name}' is archived")
    return acct


def _validate(db: Session, ctx: OrgContext, spec: EntrySpec) -> list[Line]:
    lines = [ln for ln in spec.lines if ln.debit or ln.credit]
    if len(lines) < 2:
        raise ValidationFailed("A journal entry needs at least two lines")
    for ln in lines:
        if ln.debit < 0 or ln.credit < 0:
            raise ValidationFailed("Journal amounts cannot be negative")
        if ln.debit and ln.credit:
            raise ValidationFailed("A journal line is either a debit or a credit")
    dr = sum(ln.debit for ln in lines)
    cr = sum(ln.credit for ln in lines)
    if dr != cr:
        raise ValidationFailed(f"Unbalanced entry: debit {dr} != credit {cr}")
    acct_ids = {ln.account_id for ln in lines}
    found = db.scalar(
        select(func.count())
        .select_from(Account)
        .where(Account.id.in_(acct_ids), Account.org_id == ctx.org_id)
    )
    if found != len(acct_ids):
        raise ValidationFailed("Journal references an account outside this business")
    return lines


def post_entry(
    db: Session,
    ctx: OrgContext,
    spec: EntrySpec,
    source_txn_id: uuid.UUID | None = None,
    reversal_of_id: uuid.UUID | None = None,
) -> JournalEntry:
    lines = _validate(db, ctx, spec)
    entry = JournalEntry(
        org_id=ctx.org_id,
        entry_date=spec.entry_date,
        voucher_type=spec.voucher_type,
        narration=spec.narration[:2000],
        source_txn_id=source_txn_id,
        reversal_of_id=reversal_of_id,
        created_by=ctx.user_id,
    )
    db.add(entry)
    db.flush()
    for i, ln in enumerate(lines):
        db.add(
            JournalLine(
                org_id=ctx.org_id,
                entry_id=entry.id,
                line_no=i,
                account_id=ln.account_id,
                debit_paise=ln.debit,
                credit_paise=ln.credit,
                event_id=ln.event_id,
                client_id=ln.client_id,
                vendor_id=ln.vendor_id,
                memo=ln.memo,
            )
        )
    db.flush()
    return entry


def reverse_entry(
    db: Session, ctx: OrgContext, entry_id: uuid.UUID, on: date, reason: str
) -> JournalEntry:
    original = db.get(JournalEntry, entry_id)
    if original is None or original.org_id != ctx.org_id:
        raise NotFound("Journal entry not found")
    already = db.scalar(select(JournalEntry.id).where(JournalEntry.reversal_of_id == entry_id))
    if already:
        raise Conflict("This entry has already been reversed")
    lines = db.scalars(
        select(JournalLine).where(JournalLine.entry_id == entry_id).order_by(JournalLine.line_no)
    ).all()
    spec = EntrySpec(
        entry_date=on,
        voucher_type=original.voucher_type,
        narration=f"Reversal: {original.narration} — {reason}",
        lines=[
            Line(
                account_id=ln.account_id,
                debit=ln.credit_paise,
                credit=ln.debit_paise,
                event_id=ln.event_id,
                client_id=ln.client_id,
                vendor_id=ln.vendor_id,
                memo=ln.memo,
            )
            for ln in lines
        ],
    )
    return post_entry(
        db, ctx, spec, source_txn_id=original.source_txn_id, reversal_of_id=original.id
    )


# ---------- balance queries (all deterministic SQL) ----------


def balance_signed(
    db: Session,
    org_id: uuid.UUID,
    *,
    account_id: uuid.UUID | None = None,
    system_key: str | None = None,
    as_of: date | None = None,
    date_from: date | None = None,
    client_id: uuid.UUID | None = None,
    vendor_id: uuid.UUID | None = None,
    event_id: uuid.UUID | None = None,
) -> int:
    """Debit minus credit for the filtered lines."""
    q = (
        select(func.coalesce(func.sum(JournalLine.debit_paise - JournalLine.credit_paise), 0))
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(JournalLine.org_id == org_id)
    )
    if system_key:
        q = q.join(
            Account, and_(Account.id == JournalLine.account_id, Account.system_key == system_key)
        )
    if account_id:
        q = q.where(JournalLine.account_id == account_id)
    if as_of:
        q = q.where(JournalEntry.entry_date <= as_of)
    if date_from:
        q = q.where(JournalEntry.entry_date >= date_from)
    if client_id:
        q = q.where(JournalLine.client_id == client_id)
    if vendor_id:
        q = q.where(JournalLine.vendor_id == vendor_id)
    if event_id:
        q = q.where(JournalLine.event_id == event_id)
    return int(db.scalar(q) or 0)


def client_advance_balance(db: Session, org_id: uuid.UUID, client_id: uuid.UUID | None) -> int:
    """Advance we are holding for the client (liability; credit-normal, returned positive)."""
    if client_id is None:
        return 0
    return -balance_signed(db, org_id, system_key="client_advances", client_id=client_id)


def vendor_advance_balance(db: Session, org_id: uuid.UUID, vendor_id: uuid.UUID | None) -> int:
    if vendor_id is None:
        return 0
    return balance_signed(db, org_id, system_key="vendor_advances", vendor_id=vendor_id)
