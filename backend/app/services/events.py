"""Events as projects + cost centres. All money figures come from the journal."""

import uuid
from collections import defaultdict
from typing import Literal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, aliased

from app.core.auth import OrgContext
from app.core.errors import Conflict, ValidationFailed
from app.models import (
    Account,
    Client,
    Event,
    EventBudget,
    EventTask,
    JournalEntry,
    JournalLine,
    Transaction,
    TransactionCategory,
)
from app.schemas.core import (
    BudgetLineIn,
    BudgetLineOut,
    EventDetail,
    EventFinancials,
    EventIn,
    EventOut,
    EventPatch,
    TaskIn,
    TaskOut,
    TaskPatch,
)
from app.services.common import audit, get_in_org, snapshot

WARN_BP = 8000  # warn at 80% of budget


_Reversal = aliased(JournalEntry)


def _alert(used_bp: int | None) -> Literal["none", "warning", "over"]:
    if used_bp is None:
        return "none"
    if used_bp > 10000:
        return "over"
    if used_bp >= WARN_BP:
        return "warning"
    return "none"


def _bp(part: int, whole: int) -> int | None:
    return (part * 10000) // whole if whole > 0 else None


def financials(
    db: Session, org_id: uuid.UUID, events: list[Event]
) -> dict[uuid.UUID, EventFinancials]:
    """Batch-compute event financials from journal lines tagged with each event."""
    ids = [e.id for e in events]
    if not ids:
        return {}
    rows = db.execute(
        select(
            JournalLine.event_id,
            Account.type,
            Account.system_key,
            Account.is_money_account,
            func.sum(JournalLine.debit_paise),
            func.sum(JournalLine.credit_paise),
            # money split by party dimension (for cash received vs paid, incl. refunds)
            func.sum(case((JournalLine.vendor_id.is_(None), JournalLine.debit_paise), else_=0)),
            func.sum(case((JournalLine.client_id.is_not(None), JournalLine.credit_paise), else_=0)),
        )
        .join(Account, Account.id == JournalLine.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(
            JournalLine.org_id == org_id,
            JournalLine.event_id.in_(ids),
            # An entry and its reversal cancel out. Leave both out, so an undone cash expense
            # doesn't show up as money received (or paid) for the event.
            JournalEntry.reversal_of_id.is_(None),
            JournalEntry.id.not_in(
                select(_Reversal.reversal_of_id).where(
                    _Reversal.org_id == org_id, _Reversal.reversal_of_id.is_not(None)
                )
            ),
        )
        .group_by(JournalLine.event_id, Account.type, Account.system_key, Account.is_money_account)
    ).all()
    agg: dict[uuid.UUID, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for eid, atype, key, is_money, dr, cr, dr_not_vendor, cr_client in rows:
        a = agg[eid]
        dr, cr = int(dr or 0), int(cr or 0)
        if atype == "income":
            a["revenue"] += cr - dr
        elif atype == "expense":
            a["expenses"] += dr - cr
        if is_money:
            # received: inflows not from vendors, minus refunds paid back to clients
            a["received"] += int(dr_not_vendor or 0) - int(cr_client or 0)
            # paid: outflows not to clients, minus refunds received from vendors
            a["paid"] += (cr - int(cr_client or 0)) - (dr - int(dr_not_vendor or 0))
        if key == "ar":
            a["receivable"] += dr - cr
        elif key == "ap":
            a["payable"] += cr - dr
        elif key == "client_advances":
            a["client_adv"] += cr - dr
        elif key == "vendor_advances":
            a["vendor_adv"] += dr - cr

    out = {}
    for e in events:
        a = agg[e.id]
        revenue, expenses = a["revenue"], a["expenses"]
        profit = revenue - expenses
        used = _bp(expenses, e.budget_paise)
        out[e.id] = EventFinancials(
            contract_value_paise=e.contract_value_paise,
            budget_paise=e.budget_paise,
            revenue_paise=revenue,
            expenses_paise=expenses,
            profit_paise=profit,
            margin_bp=_bp(profit, revenue) if revenue > 0 else None,
            expected_profit_paise=e.contract_value_paise - e.budget_paise,
            cash_received_paise=a["received"],
            cash_paid_paise=a["paid"],
            remaining_from_client_paise=max(e.contract_value_paise - a["received"], 0),
            receivable_paise=a["receivable"],
            client_advance_paise=a["client_adv"],
            payable_paise=a["payable"],
            vendor_advance_paise=a["vendor_adv"],
            budget_used_bp=used,
            budget_alert=_alert(used),
        )
    return out


def budget_lines(db: Session, ctx: OrgContext, event: Event) -> list[BudgetLineOut]:
    budgets = {
        b.category_id: b.amount_paise
        for b in db.scalars(select(EventBudget).where(EventBudget.event_id == event.id)).all()
    }
    actual_rows = db.execute(
        select(
            TransactionCategory.id,
            TransactionCategory.name,
            func.sum(JournalLine.debit_paise - JournalLine.credit_paise),
        )
        .join(JournalLine, JournalLine.account_id == TransactionCategory.account_id)
        .where(
            JournalLine.org_id == ctx.org_id,
            JournalLine.event_id == event.id,
            TransactionCategory.kind == "expense",
        )
        .group_by(TransactionCategory.id, TransactionCategory.name)
    ).all()
    actual = {r[0]: (r[1], int(r[2] or 0)) for r in actual_rows}
    names = (
        dict(
            db.execute(
                select(TransactionCategory.id, TransactionCategory.name).where(
                    TransactionCategory.id.in_(set(budgets) | set(actual))
                )
            ).all()
        )
        if (budgets or actual)
        else {}
    )
    out = []
    for cid in sorted(set(budgets) | set(actual), key=lambda c: names.get(c, "")):
        b = budgets.get(cid, 0)
        act = actual.get(cid, ("", 0))[1]
        used = _bp(act, b) if b else None
        alert = _alert(used) if b else ("over" if act > 0 and cid in budgets else "none")
        out.append(
            BudgetLineOut(
                category_id=cid,
                category_name=names.get(cid, ""),
                budget_paise=b,
                actual_paise=act,
                used_bp=used,
                alert=alert,
            )
        )
    return out


def _check_client(db: Session, ctx: OrgContext, client_id: uuid.UUID | None) -> None:
    if client_id:
        get_in_org(db, Client, client_id, ctx, "Client")


def _set_budgets(db: Session, ctx: OrgContext, event: Event, lines: list[BudgetLineIn]) -> None:
    seen = set()
    for ln in lines:
        if ln.category_id in seen:
            raise ValidationFailed("A category appears twice in the budget")
        seen.add(ln.category_id)
        cat = get_in_org(db, TransactionCategory, ln.category_id, ctx, "Category")
        if cat.kind != "expense":
            raise ValidationFailed("Budgets use expense categories")
    for old in db.scalars(select(EventBudget).where(EventBudget.event_id == event.id)).all():
        db.delete(old)
    db.flush()
    for ln in lines:
        if ln.amount_paise > 0:
            db.add(
                EventBudget(
                    org_id=ctx.org_id,
                    event_id=event.id,
                    category_id=ln.category_id,
                    amount_paise=ln.amount_paise,
                )
            )
    db.flush()


def create(db: Session, ctx: OrgContext, data: EventIn) -> Event:
    _check_client(db, ctx, data.client_id)
    if data.start_date and data.end_date and data.end_date < data.start_date:
        raise ValidationFailed("End date is before the start date")
    ev = Event(org_id=ctx.org_id, **data.model_dump(exclude={"budgets"}))
    db.add(ev)
    db.flush()
    if data.budgets:
        _set_budgets(db, ctx, ev, data.budgets)
        if not data.budget_paise:
            ev.budget_paise = sum(b.amount_paise for b in data.budgets)
    audit(db, ctx, "create", ev)
    return ev


def update(db: Session, ctx: OrgContext, ev: Event, patch: EventPatch) -> Event:
    before = snapshot(ev)
    changes = patch.model_dump(exclude_unset=True)
    if "client_id" in changes:
        _check_client(db, ctx, changes["client_id"])
    for k, v in changes.items():
        setattr(ev, k, v)
    if ev.start_date and ev.end_date and ev.end_date < ev.start_date:
        raise ValidationFailed("End date is before the start date")
    db.flush()
    audit(db, ctx, "update", ev, before)
    return ev


def set_budgets(
    db: Session, ctx: OrgContext, ev: Event, lines: list[BudgetLineIn], sync_total: bool
) -> None:
    before = snapshot(ev)
    _set_budgets(db, ctx, ev, lines)
    if sync_total:
        ev.budget_paise = sum(b.amount_paise for b in lines)
    db.flush()
    audit(db, ctx, "update_budget", ev, before)


def delete(db: Session, ctx: OrgContext, ev: Event) -> None:
    used = db.scalar(
        select(func.count()).select_from(Transaction).where(Transaction.event_id == ev.id)
    )
    if used:
        raise Conflict("This event has transactions. Mark it cancelled instead of deleting.")
    audit(db, ctx, "delete", ev, snapshot(ev))
    for m in (EventBudget, EventTask):
        for row in db.scalars(select(m).where(m.event_id == ev.id)).all():
            db.delete(row)
    db.delete(ev)
    db.flush()


def to_out(
    db: Session, ctx: OrgContext, events: list[Event], with_fin: bool = True
) -> list[EventOut]:
    fin = financials(db, ctx.org_id, events) if with_fin else {}
    cids = {e.client_id for e in events if e.client_id}
    cnames = (
        dict(db.execute(select(Client.id, Client.name).where(Client.id.in_(cids))).all())
        if cids
        else {}
    )
    out = []
    for e in events:
        o = EventOut.model_validate(e)
        o.client_name = cnames.get(e.client_id) if e.client_id else None
        o.financials = fin.get(e.id)
        out.append(o)
    return out


def detail(db: Session, ctx: OrgContext, ev: Event) -> EventDetail:
    base = to_out(db, ctx, [ev])[0]
    tasks = db.scalars(
        select(EventTask)
        .where(EventTask.event_id == ev.id)
        .order_by(EventTask.is_done, EventTask.sort_order, EventTask.due_date)
    ).all()
    return EventDetail(
        **base.model_dump(),
        budgets=budget_lines(db, ctx, ev),
        tasks=[TaskOut.model_validate(t) for t in tasks],
    )


# ------------------------------------------------------------------ tasks


def add_task(db: Session, ctx: OrgContext, ev: Event, data: TaskIn) -> EventTask:
    n = db.scalar(select(func.count()).select_from(EventTask).where(EventTask.event_id == ev.id))
    t = EventTask(org_id=ctx.org_id, event_id=ev.id, sort_order=int(n or 0), **data.model_dump())
    db.add(t)
    db.flush()
    return t


def update_task(db: Session, ctx: OrgContext, task: EventTask, patch: TaskPatch) -> EventTask:
    for k, v in patch.model_dump(exclude_unset=True).items():
        setattr(task, k, v)
    db.flush()
    return task
