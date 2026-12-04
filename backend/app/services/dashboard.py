"""The owner's at-a-glance view. Composes report queries; no figures are computed elsewhere."""

import uuid
from datetime import date, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.dates import add_months, month_start, period_range, today_ist
from app.models import Event, Transaction
from app.models.events import ACTIVE_STATUSES, PIPELINE_STATUSES
from app.services import events as event_svc
from app.services import reports
from app.services import transactions as txn_svc


def build(
    db: Session,
    ctx: OrgContext,
    *,
    period: str = "month",
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    today = today_ist()
    fy_month = reports.org_fy_month(db, ctx)
    if period == "custom" and date_from and date_to:
        d0, d1 = date_from, date_to
    else:
        d0, d1 = period_range(period if period != "custom" else "month", today, fy_month)

    pl = reports.profit_loss(db, ctx, d0, d1, event_id)
    money = reports.money_accounts(db, ctx)
    recv = reports.outstanding(db, ctx, "receivable")
    pay = reports.outstanding(db, ctx, "payable")

    series_from = d0 if (d1 - d0).days > 120 else add_months(month_start(d1), -5)
    series = reports.monthly_series(db, ctx, series_from, d1, event_id)

    open_q = select(Event).where(Event.org_id == ctx.org_id)
    upcoming = list(
        db.scalars(
            open_q.where(Event.start_date >= today, Event.status.not_in(("cancelled", "completed")))
            .order_by(Event.start_date)
            .limit(6)
        ).all()
    )
    active = list(db.scalars(open_q.where(Event.status.in_(ACTIVE_STATUSES))).all())
    pipeline_count = len(db.scalars(open_q.where(Event.status.in_(PIPELINE_STATUSES))).all())

    active_out = event_svc.to_out(db, ctx, active)
    alerts: list[dict[str, Any]] = []
    for e in active_out:
        f = e.financials
        if f and f.budget_alert != "none":
            alerts.append(
                {
                    "event_id": e.id,
                    "event_name": e.name,
                    "level": f.budget_alert,
                    "budget_paise": f.budget_paise,
                    "spent_paise": f.expenses_paise,
                    "used_bp": f.budget_used_bp,
                }
            )
    alerts.sort(key=lambda a: -(a["used_bp"] or 0))

    prof_events = reports.event_profitability(db, ctx)
    prof_events.sort(key=lambda e: -(e["financials"]["profit_paise"] if e["financials"] else 0))

    recent = list(
        db.scalars(
            select(Transaction)
            .where(Transaction.org_id == ctx.org_id)
            .order_by(Transaction.created_at.desc())
            .limit(8)
        ).all()
    )

    horizon = today + timedelta(days=14)
    deadlines = []
    for side, data in (("receive", recv), ("pay", pay)):
        for r in data["rows"]:
            due = r["due_date"] or r["date"]
            if due <= horizon:
                deadlines.append({**r, "side": side, "due": due})
    deadlines.sort(key=lambda r: r["due"])

    return {
        "period": {"key": period, "date_from": d0, "date_to": d1},
        "totals": {
            "revenue_paise": pl["total_income_paise"],
            "expenses_paise": pl["total_expenses_paise"],
            "net_profit_paise": pl["net_profit_paise"],
            "margin_bp": pl["margin_bp"],
            "cash_balance_paise": sum(m["balance_paise"] for m in money if m["subtype"] == "cash"),
            "bank_balance_paise": sum(m["balance_paise"] for m in money if m["subtype"] == "bank"),
            "to_receive_paise": recv["total_paise"],
            "client_advances_paise": recv["total_advances_paise"],
            "to_pay_paise": pay["total_paise"],
            "vendor_advances_paise": pay["total_advances_paise"],
            "active_events": len(active),
            "upcoming_events": len(upcoming),
            "pipeline_events": pipeline_count,
        },
        "money_accounts": money,
        "monthly": series,
        "expense_by_category": reports.category_breakdown(db, ctx, "expense", d0, d1, event_id),
        "upcoming_events": [e.model_dump() for e in event_svc.to_out(db, ctx, upcoming)],
        "event_profitability": prof_events[:8],
        "recent_transactions": [t.model_dump() for t in txn_svc.to_out(db, recent)],
        "deadlines": deadlines[:10],
        "budget_alerts": alerts[:10],
    }
