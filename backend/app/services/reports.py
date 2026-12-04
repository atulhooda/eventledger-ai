"""Financial reports. Every figure is a deterministic SQL aggregate over the journal."""

import uuid
from collections import defaultdict
from datetime import date, timedelta
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.dates import add_months, month_start, today_ist
from app.models import (
    Account,
    Client,
    Event,
    JournalEntry,
    JournalLine,
    Organization,
    Transaction,
    TransactionCategory,
    Vendor,
)
from app.models.accounting import DEBIT_NORMAL
from app.models.events import ACTIVE_STATUSES
from app.services import events as event_svc
from app.services import transactions as txn_svc


def _account_sums(
    db: Session,
    org_id: uuid.UUID,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
    types: tuple[str, ...] | None = None,
) -> list[dict[str, Any]]:
    q = (
        select(
            Account.id,
            Account.code,
            Account.name,
            Account.type,
            Account.system_key,
            func.coalesce(func.sum(JournalLine.debit_paise), 0),
            func.coalesce(func.sum(JournalLine.credit_paise), 0),
        )
        .join(JournalLine, JournalLine.account_id == Account.id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(Account.org_id == org_id)
    )
    if date_from:
        q = q.where(JournalEntry.entry_date >= date_from)
    if date_to:
        q = q.where(JournalEntry.entry_date <= date_to)
    if event_id:
        q = q.where(JournalLine.event_id == event_id)
    if types:
        q = q.where(Account.type.in_(types))
    q = q.group_by(Account.id).order_by(Account.code)
    out = []
    for aid, code, name, atype, key, dr, cr in db.execute(q).all():
        dr, cr = int(dr), int(cr)
        natural = dr - cr if atype in DEBIT_NORMAL else cr - dr
        out.append(
            dict(
                account_id=aid,
                code=code,
                name=name,
                type=atype,
                system_key=key,
                debit_paise=dr,
                credit_paise=cr,
                balance_paise=natural,
            )
        )
    return out


def trial_balance(db: Session, ctx: OrgContext, as_of: date) -> dict[str, Any]:
    rows = _account_sums(db, ctx.org_id, date_to=as_of)
    out_rows = []
    td = tc = 0
    for r in rows:
        net = r["debit_paise"] - r["credit_paise"]
        if net == 0 and r["debit_paise"] == 0:
            continue
        d, c = (net, 0) if net >= 0 else (0, -net)
        td += d
        tc += c
        out_rows.append({**r, "closing_debit_paise": d, "closing_credit_paise": c})
    return {
        "as_of": as_of,
        "rows": out_rows,
        "total_debit_paise": td,
        "total_credit_paise": tc,
        "balanced": td == tc,
    }


def profit_loss(
    db: Session, ctx: OrgContext, date_from: date, date_to: date, event_id: uuid.UUID | None = None
) -> dict[str, Any]:
    rows = _account_sums(
        db,
        ctx.org_id,
        date_from=date_from,
        date_to=date_to,
        event_id=event_id,
        types=("income", "expense"),
    )
    income = [r for r in rows if r["type"] == "income" and r["balance_paise"]]
    expense = [r for r in rows if r["type"] == "expense" and r["balance_paise"]]
    ti = sum(r["balance_paise"] for r in income)
    te = sum(r["balance_paise"] for r in expense)
    return {
        "date_from": date_from,
        "date_to": date_to,
        "event_id": event_id,
        "income": income,
        "expenses": expense,
        "total_income_paise": ti,
        "total_expenses_paise": te,
        "net_profit_paise": ti - te,
        "margin_bp": ((ti - te) * 10000 // ti) if ti > 0 else None,
    }


def balance_sheet(db: Session, ctx: OrgContext, as_of: date) -> dict[str, Any]:
    rows = _account_sums(db, ctx.org_id, date_to=as_of)
    assets = [r for r in rows if r["type"] == "asset" and r["balance_paise"]]
    liabilities = [r for r in rows if r["type"] == "liability" and r["balance_paise"]]
    equity = [r for r in rows if r["type"] == "equity" and r["balance_paise"]]
    profit = sum(r["balance_paise"] for r in rows if r["type"] == "income") - sum(
        r["balance_paise"] for r in rows if r["type"] == "expense"
    )
    ta = sum(r["balance_paise"] for r in assets)
    tl = sum(r["balance_paise"] for r in liabilities)
    te = sum(r["balance_paise"] for r in equity) + profit
    return {
        "as_of": as_of,
        "assets": assets,
        "liabilities": liabilities,
        "equity": equity,
        "current_profit_paise": profit,
        "total_assets_paise": ta,
        "total_liabilities_paise": tl,
        "total_equity_paise": te,
        "balanced": ta == tl + te,
    }


def _money_movements(
    db: Session, org_id: uuid.UUID, date_from: date, date_to: date
) -> list[tuple[str, str | None, int]]:
    """Per (txn kind, category) net cash movement, excluding transfers between own accounts."""
    q = (
        select(
            Transaction.kind,
            TransactionCategory.name,
            func.sum(JournalLine.debit_paise - JournalLine.credit_paise),
        )
        .select_from(JournalLine)
        .join(Account, Account.id == JournalLine.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .join(Transaction, Transaction.id == JournalEntry.source_txn_id)
        .outerjoin(TransactionCategory, TransactionCategory.id == Transaction.category_id)
        .where(
            JournalLine.org_id == org_id,
            Account.is_money_account.is_(True),
            JournalEntry.voucher_type != "contra",
            JournalEntry.entry_date.between(date_from, date_to),
        )
        .group_by(Transaction.kind, TransactionCategory.name)
    )
    return [(k, c, int(v or 0)) for k, c, v in db.execute(q).all()]


CASH_GROUP = {
    "income": "Income received",
    "payment_in": "Payments from clients",
    "refund_out": "Refunds to clients",
    "expense": "Expenses paid",
    "payment_out": "Payments to vendors",
    "refund_in": "Refunds from vendors",
    "opening_balance": "Opening balances",
}


def cash_flow(db: Session, ctx: OrgContext, date_from: date, date_to: date) -> dict[str, Any]:
    opening = _money_balance(db, ctx.org_id, date_from - timedelta(days=1))
    inflows: dict[str, int] = defaultdict(int)
    outflows: dict[str, int] = defaultdict(int)
    for kind, cat, amt in _money_movements(db, ctx.org_id, date_from, date_to):
        label = CASH_GROUP.get(kind, kind)
        if kind in ("expense", "income") and cat:
            label = f"{label} — {cat}"
        if amt > 0:
            inflows[label] += amt
        elif amt < 0:
            outflows[label] += -amt
    ti, to = sum(inflows.values()), sum(outflows.values())
    closing = _money_balance(db, ctx.org_id, date_to)
    return {
        "date_from": date_from,
        "date_to": date_to,
        "opening_paise": opening,
        "inflows": sorted(
            ({"label": k, "amount_paise": v} for k, v in inflows.items()),
            key=lambda r: -r["amount_paise"],
        ),
        "outflows": sorted(
            ({"label": k, "amount_paise": v} for k, v in outflows.items()),
            key=lambda r: -r["amount_paise"],
        ),
        "total_in_paise": ti,
        "total_out_paise": to,
        "net_paise": ti - to,
        "closing_paise": closing,
        "reconciles": opening + ti - to == closing,
    }


def _money_balance(db: Session, org_id: uuid.UUID, as_of: date) -> int:
    q = (
        select(func.coalesce(func.sum(JournalLine.debit_paise - JournalLine.credit_paise), 0))
        .join(Account, Account.id == JournalLine.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(
            JournalLine.org_id == org_id,
            Account.is_money_account.is_(True),
            JournalEntry.entry_date <= as_of,
        )
    )
    return int(db.scalar(q) or 0)


def money_accounts(db: Session, ctx: OrgContext, as_of: date | None = None) -> list[dict[str, Any]]:
    q = (
        select(
            Account.id,
            Account.name,
            Account.subtype,
            Account.is_active,
            func.coalesce(func.sum(JournalLine.debit_paise - JournalLine.credit_paise), 0),
        )
        .outerjoin(JournalLine, JournalLine.account_id == Account.id)
        .outerjoin(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(Account.org_id == ctx.org_id, Account.is_money_account.is_(True))
    )
    if as_of:
        q = q.where((JournalEntry.entry_date <= as_of) | (JournalEntry.id.is_(None)))
    q = q.group_by(Account.id).order_by(Account.code)
    return [
        dict(account_id=a, name=n, subtype=s, is_active=act, balance_paise=int(b))
        for a, n, s, act, b in db.execute(q).all()
    ]


def category_breakdown(
    db: Session,
    ctx: OrgContext,
    kind: str,
    date_from: date,
    date_to: date,
    event_id: uuid.UUID | None = None,
) -> list[dict[str, Any]]:
    sign = (
        (JournalLine.debit_paise - JournalLine.credit_paise)
        if kind == "expense"
        else (JournalLine.credit_paise - JournalLine.debit_paise)
    )
    q = (
        select(TransactionCategory.id, TransactionCategory.name, func.sum(sign))
        .join(JournalLine, JournalLine.account_id == TransactionCategory.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(
            TransactionCategory.org_id == ctx.org_id,
            TransactionCategory.kind == kind,
            JournalEntry.entry_date.between(date_from, date_to),
        )
        .group_by(TransactionCategory.id, TransactionCategory.name)
    )
    if event_id:
        q = q.where(JournalLine.event_id == event_id)
    rows: list[dict[str, Any]] = [
        dict(category_id=c, name=n, amount_paise=int(v or 0)) for c, n, v in db.execute(q)
    ]
    rows = [r for r in rows if r["amount_paise"]]
    total = sum(r["amount_paise"] for r in rows)
    for r in rows:
        r["share_bp"] = r["amount_paise"] * 10000 // total if total else 0
    return sorted(rows, key=lambda r: -r["amount_paise"])


def party_breakdown(
    db: Session, ctx: OrgContext, party: str, date_from: date, date_to: date
) -> list[dict[str, Any]]:
    """Vendor-wise expenses or client-wise revenue."""
    model: Any
    if party == "vendor":
        col, model, atype = JournalLine.vendor_id, Vendor, "expense"
        sign = JournalLine.debit_paise - JournalLine.credit_paise
    else:
        col, model, atype = JournalLine.client_id, Client, "income"
        sign = JournalLine.credit_paise - JournalLine.debit_paise
    q = (
        select(
            model.id, model.name, func.sum(sign), func.count(func.distinct(JournalLine.event_id))
        )
        .join(JournalLine, col == model.id)
        .join(Account, Account.id == JournalLine.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(
            model.org_id == ctx.org_id,
            Account.type == atype,
            JournalEntry.entry_date.between(date_from, date_to),
        )
        .group_by(model.id, model.name)
    )
    rows = [
        dict(party_id=i, name=n, amount_paise=int(v or 0), event_count=int(ec))
        for i, n, v, ec in db.execute(q)
    ]
    return sorted([r for r in rows if r["amount_paise"]], key=lambda r: -r["amount_paise"])


def outstanding(db: Session, ctx: OrgContext, side: str) -> dict[str, Any]:
    """side='receivable' (money to receive) or 'payable' (money to pay): open bills + ageing."""
    kind = "income" if side == "receivable" else "expense"
    bills = txn_svc.open_bills(db, ctx, kind=kind)
    today = today_ist()
    buckets = {"current": 0, "1_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0}
    rows = []
    for b in bills:
        due = b.due_date or b.txn_date
        days = (today - due).days
        bucket = (
            "current"
            if days <= 0
            else "1_30"
            if days <= 30
            else "31_60"
            if days <= 60
            else "61_90"
            if days <= 90
            else "90_plus"
        )
        amt = b.outstanding_paise or 0
        buckets[bucket] += amt
        rows.append(
            {
                "txn_id": b.id,
                "date": b.txn_date,
                "due_date": b.due_date,
                "party_id": b.client_id if kind == "income" else b.vendor_id,
                "party_name": b.client_name if kind == "income" else b.vendor_name,
                "event_name": b.event_name,
                "category_name": b.category_name,
                "description": b.description,
                "amount_paise": b.amount_paise,
                "outstanding_paise": amt,
                "days_overdue": max(days, 0),
            }
        )
    adv_key = "client_advances" if side == "receivable" else "vendor_advances"
    adv_col = JournalLine.client_id if side == "receivable" else JournalLine.vendor_id
    adv_sign = (
        (JournalLine.credit_paise - JournalLine.debit_paise)
        if side == "receivable"
        else (JournalLine.debit_paise - JournalLine.credit_paise)
    )
    model = Client if side == "receivable" else Vendor
    adv_rows = db.execute(
        select(model.id, model.name, func.sum(adv_sign))
        .join(JournalLine, adv_col == model.id)
        .join(Account, (Account.id == JournalLine.account_id) & (Account.system_key == adv_key))
        .where(model.org_id == ctx.org_id)
        .group_by(model.id, model.name)
    ).all()
    advances = [dict(party_id=i, name=n, amount_paise=int(v)) for i, n, v in adv_rows if v]
    return {
        "side": side,
        "rows": rows,
        "total_paise": sum(r["outstanding_paise"] for r in rows),
        "ageing": buckets,
        "advances": advances,
        "total_advances_paise": sum(a["amount_paise"] for a in advances),
    }


def event_profitability(
    db: Session, ctx: OrgContext, include_pipeline: bool = False
) -> list[dict[str, Any]]:
    q = select(Event).where(Event.org_id == ctx.org_id, Event.status != "cancelled")
    if not include_pipeline:
        q = q.where(Event.status.in_((*ACTIVE_STATUSES, "completed")))
    evs = list(db.scalars(q.order_by(Event.start_date.desc().nulls_last())).all())
    out = event_svc.to_out(db, ctx, evs)
    return [o.model_dump() for o in out]


def monthly_series(
    db: Session, ctx: OrgContext, date_from: date, date_to: date, event_id: uuid.UUID | None = None
) -> list[dict[str, Any]]:
    month = func.date_trunc("month", JournalEntry.entry_date)
    q = (
        select(
            month,
            func.sum(
                case(
                    (Account.type == "income", JournalLine.credit_paise - JournalLine.debit_paise),
                    else_=0,
                )
            ),
            func.sum(
                case(
                    (Account.type == "expense", JournalLine.debit_paise - JournalLine.credit_paise),
                    else_=0,
                )
            ),
            func.sum(
                case(
                    (
                        (Account.is_money_account.is_(True))
                        & (JournalEntry.voucher_type != "contra")
                        & (JournalEntry.voucher_type != "journal"),
                        JournalLine.debit_paise,
                    ),
                    else_=0,
                )
            ),
            func.sum(
                case(
                    (
                        (Account.is_money_account.is_(True))
                        & (JournalEntry.voucher_type != "contra")
                        & (JournalEntry.voucher_type != "journal"),
                        JournalLine.credit_paise,
                    ),
                    else_=0,
                )
            ),
        )
        .join(Account, Account.id == JournalLine.account_id)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(
            JournalLine.org_id == ctx.org_id, JournalEntry.entry_date.between(date_from, date_to)
        )
        .group_by(month)
    )
    if event_id:
        q = q.where(JournalLine.event_id == event_id)
    data = {r[0].date() if hasattr(r[0], "date") else r[0]: r for r in db.execute(q).all()}
    out = []
    m = month_start(date_from)
    while m <= date_to:
        r = data.get(m)
        inc, exp, mi, mo = (int(x or 0) for x in (r[1:] if r else (0, 0, 0, 0)))
        out.append(
            {
                "month": m.isoformat()[:7],
                "income_paise": inc,
                "expenses_paise": exp,
                "profit_paise": inc - exp,
                "money_in_paise": mi,
                "money_out_paise": mo,
            }
        )
        m = add_months(m, 1)
    return out


def org_fy_month(db: Session, ctx: OrgContext) -> int:
    org = db.get(Organization, ctx.org_id)
    return org.fy_start_month if org else 4
