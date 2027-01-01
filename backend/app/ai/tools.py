"""The assistant's tools. The model may call only what is registered here.

* read tools return deterministic figures from the reporting services (pre-formatted, so
  the model repeats numbers instead of computing them) plus a UI card;
* draft tools create or edit drafts – they never write business data;
* `navigate` returns an allowlisted in-app route built here, never a model-supplied URL.

Every call is validated with Pydantic and checked against the user's role.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai import drafts, matching
from app.ai.fmt import day, inr
from app.ai.said import Said
from app.core.auth import OrgContext, Permission
from app.core.dates import add_months, fy_end, fy_start, month_start, today_ist
from app.core.errors import AppError
from app.models import (
    AiConversation,
    AiDraft,
    Client,
    Event,
    Transaction,
    Vendor,
)
from app.models.ai import OPEN_DRAFT
from app.models.events import ACTIVE_STATUSES, PIPELINE_STATUSES
from app.services import events as events_svc
from app.services import parties as parties_svc
from app.services import reports
from app.services import transactions as txn_svc


@dataclass
class Turn:
    """What one assistant turn produced, for the UI and for memory."""

    drafts: dict[str, AiDraft] = field(default_factory=dict)
    cards: list[dict[str, Any]] = field(default_factory=list)
    actions: list[dict[str, Any]] = field(default_factory=list)
    focus: dict[str, dict[str, str]] = field(default_factory=dict)
    tools_called: list[str] = field(default_factory=list)


@dataclass
class ToolCtx:
    db: Session
    ctx: OrgContext
    conversation: AiConversation | None
    page_event_id: uuid.UUID | None
    source: str
    batch_id: uuid.UUID | None
    turn: Turn
    default_event_id: uuid.UUID | None = None  # offline parser only
    said: Said | None = None  # the user's words, to check the model against
    side_checked: bool = False


@dataclass
class Tool:
    name: str
    description: str
    args: type[BaseModel]
    perm: Permission
    kind: Literal["read", "draft", "ui"]
    fn: Callable[[ToolCtx, Any], dict[str, Any]]


REGISTRY: dict[str, Tool] = {}


def tool(
    name: str, description: str, args: type[BaseModel], perm: Permission, kind: str
) -> Callable[[Callable[[ToolCtx, Any], dict[str, Any]]], Callable[[ToolCtx, Any], dict[str, Any]]]:
    def deco(
        fn: Callable[[ToolCtx, Any], dict[str, Any]],
    ) -> Callable[[ToolCtx, Any], dict[str, Any]]:
        REGISTRY[name] = Tool(name, description, args, perm, kind, fn)  # type: ignore[arg-type]
        return fn

    return deco


def call(tc: ToolCtx, name: str, raw: dict[str, Any] | None) -> dict[str, Any]:
    """Run one tool call. Errors come back as data so the model can recover or ask."""
    t = REGISTRY.get(name)
    if t is None:
        return {"error": f"Unknown tool {name}"}
    tc.turn.tools_called.append(name)
    if not drafts.can(tc.ctx, t.perm):
        return {"error": "Not allowed for your role"}
    try:
        args = t.args.model_validate(raw or {})
    except ValidationError as e:
        problems = "; ".join(
            f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors()[:5]
        )
        return {"error": f"Invalid arguments – {problems}"}
    try:
        with tc.db.begin_nested():
            return t.fn(tc, args)
    except AppError as e:
        return {"error": e.message}


# ---------------------------------------------------------------- shared helpers


class _A(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


Period = Literal[
    "today", "yesterday", "this_week", "last_week", "next_week", "this_month", "last_month",
    "this_fy", "last_fy", "all_time", "custom",
]  # fmt: skip


def period_range(
    db: Session, ctx: OrgContext, period: str | None, date_from: str | None, date_to: str | None,
    month: str | None = None,
) -> tuple[date, date, str]:  # fmt: skip
    today = today_ist()
    fy_m = reports.org_fy_month(db, ctx)
    if month:
        try:
            y, m = (int(x) for x in month[:7].split("-"))
            start = date(y, m, 1)
            return start, add_months(start, 1) - timedelta(days=1), start.strftime("%B %Y")
        except ValueError:
            pass
    if period == "custom" or (date_from and not period):
        try:
            a = date.fromisoformat(date_from or "")
            b = date.fromisoformat(date_to or "") if date_to else today
            return a, b, f"{day(a)} – {day(b)}"
        except ValueError:
            pass
    p = period or "this_month"
    if p == "today":
        return today, today, "today"
    if p == "yesterday":
        yday = today - timedelta(days=1)
        return yday, yday, "yesterday"
    if p in ("this_week", "last_week", "next_week"):
        start = today - timedelta(days=today.weekday())
        shift = {"this_week": 0, "last_week": -7, "next_week": 7}[p]
        start += timedelta(days=shift)
        return start, start + timedelta(days=6), p.replace("_", " ")
    if p == "last_month":
        start = add_months(month_start(today), -1)
        return start, month_start(today) - timedelta(days=1), start.strftime("%B %Y")
    if p == "this_fy":
        a = fy_start(today, fy_m)
        return a, fy_end(today, fy_m), f"FY {a.year}-{str(a.year + 1)[2:]}"
    if p == "last_fy":
        a = fy_start(today, fy_m)
        a = date(a.year - 1, a.month, 1)
        return a, fy_end(a, fy_m), f"FY {a.year}-{str(a.year + 1)[2:]}"
    if p == "all_time":
        return date(2000, 1, 1), today, "all time"
    start = month_start(today)
    return start, add_months(start, 1) - timedelta(days=1), start.strftime("%B %Y")


def _focus(tc: ToolCtx, kind: str, rid: uuid.UUID | str, name: str) -> None:
    tc.turn.focus[kind] = {"id": str(rid), "name": name}


def _entity(
    tc: ToolCtx, kind: matching.Kind, query: str | None, *, category_kind: str | None = None
) -> tuple[uuid.UUID | None, dict[str, Any] | None]:
    """Resolve a name for a *read*; returns (id, None) or (None, a clarification payload)."""
    if not query:
        return None, None
    r = matching.resolve(
        tc.db, tc.ctx, kind, query, prefer_id=tc.page_event_id, category_kind=category_kind
    )
    if r.status in ("matched", "suggested") and r.match:
        _focus(tc, kind, r.match.id, r.match.name)
        return r.match.id, None
    if r.status == "ambiguous":
        return None, {
            "needs_clarification": f"Which {kind} did you mean?",
            "options": [c.name for c in r.candidates],
        }
    return None, {"not_found": f"No {kind} matching “{query}”"}


def _money_rows(
    rows: list[dict[str, Any]], key: str, label: str, n: int = 8
) -> list[dict[str, Any]]:
    return [{"label": r[label], "value_paise": int(r[key])} for r in rows[:n]]


# ---------------------------------------------------------------- read tools


class FindArgs(_A):
    query: str = Field(description="A name as the user said it")
    kinds: list[Literal["event", "client", "vendor"]] = Field(
        default_factory=lambda: ["event", "client", "vendor"]  # type: ignore[arg-type]
    )


@tool(
    "find_records",
    "Look up events, clients or vendors by a spoken/approximate name. Use when unsure which "
    "record the user means.",
    FindArgs, Permission.VIEW, "read",
)  # fmt: skip
def find_records(tc: ToolCtx, a: FindArgs) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k in a.kinds:
        r = matching.resolve(tc.db, tc.ctx, k, a.query, prefer_id=tc.page_event_id)
        out[k] = {
            "status": r.status,
            "best": r.match.name if r.match else None,
            "options": [f"{c.name} ({c.detail})" if c.detail else c.name for c in r.candidates],
        }
    return out


class NoArgs(_A):
    pass


@tool("get_balances", "Current cash and bank balances.", NoArgs, Permission.VIEW, "read")
def get_balances(tc: ToolCtx, a: NoArgs) -> dict[str, Any]:
    rows = [r for r in reports.money_accounts(tc.db, tc.ctx) if r["is_active"]]
    total = sum(r["balance_paise"] for r in rows)
    tc.turn.cards.append(
        {
            "type": "stats",
            "title": "Cash & bank",
            "items": [
                *_money_rows(rows, "balance_paise", "name"),
                {"label": "Total", "value_paise": total},
            ],
        }
    )
    return {
        "accounts": [{"name": r["name"], "balance": inr(r["balance_paise"])} for r in rows],
        "total": inr(total),
    }


class PeriodArgs(_A):
    period: Period | None = Field(default=None, description="Default this_month")
    month: str | None = Field(default=None, description="A specific month YYYY-MM")
    date_from: str | None = None
    date_to: str | None = None
    event: str | None = Field(default=None, description="Limit to one event (name)")


@tool(
    "get_profit_loss",
    "Revenue, expenses and profit for a period, optionally for one event.",
    PeriodArgs, Permission.VIEW, "read",
)  # fmt: skip
def get_profit_loss(tc: ToolCtx, a: PeriodArgs) -> dict[str, Any]:
    eid, err = _entity(tc, "event", a.event)
    if err:
        return err
    f, t, label = period_range(tc.db, tc.ctx, a.period, a.date_from, a.date_to, a.month)
    pl = reports.profit_loss(tc.db, tc.ctx, f, t, eid)
    tc.turn.cards.append(
        {
            "type": "stats",
            "title": f"Profit · {label}",
            "items": [
                {"label": "Revenue", "value_paise": pl["total_income_paise"]},
                {"label": "Expenses", "value_paise": pl["total_expenses_paise"]},
                {"label": "Profit", "value_paise": pl["net_profit_paise"]},
            ],
            "link": "/reports?tab=overview",
        }
    )
    margin = pl["margin_bp"]
    return {
        "period": label,
        "revenue": inr(pl["total_income_paise"]),
        "expenses": inr(pl["total_expenses_paise"]),
        "profit": inr(pl["net_profit_paise"]),
        "margin": f"{margin / 100:.1f}%" if margin is not None else None,
        "top_expenses": [
            {"name": r["name"], "amount": inr(r["balance_paise"])}
            for r in sorted(pl["expenses"], key=lambda r: -r["balance_paise"])[:5]
        ],
    }


class CategoryArgs(PeriodArgs):
    kind: Literal["expense", "income"] = "expense"
    category: str | None = Field(default=None, description="Only this category")


@tool(
    "get_spending_by_category",
    "Category-wise totals (where the money went) for a period, optionally one event.",
    CategoryArgs, Permission.VIEW, "read",
)  # fmt: skip
def get_spending_by_category(tc: ToolCtx, a: CategoryArgs) -> dict[str, Any]:
    eid, err = _entity(tc, "event", a.event)
    if err:
        return err
    if a.event and not a.period and not a.month and not a.date_from:
        a.period = "all_time"
    f, t, label = period_range(tc.db, tc.ctx, a.period, a.date_from, a.date_to, a.month)
    rows = reports.category_breakdown(tc.db, tc.ctx, a.kind, f, t, eid)
    if a.category:
        cid, cerr = _entity(tc, "category", a.category, category_kind=a.kind)
        if cerr:
            return cerr
        rows = [r for r in rows if r["category_id"] == cid]
    total = sum(r["amount_paise"] for r in rows)
    tc.turn.cards.append(
        {
            "type": "bars",
            "title": f"{'Spending' if a.kind == 'expense' else 'Income'} by category · {label}",
            "items": _money_rows(rows, "amount_paise", "name", 10),
            "link": f"/transactions?{'event_id=' + str(eid) + '&' if eid else ''}tab="
            + ("expenses" if a.kind == "expense" else "income"),
        }
    )
    return {
        "period": label,
        "total": inr(total),
        "categories": [
            {
                "name": r["name"],
                "amount": inr(r["amount_paise"]),
                "share": f"{r['share_bp'] / 100:.1f}%",
            }
            for r in rows[:10]
        ],
    }


class EventArg(_A):
    event: str = Field(description="Event name as said")


@tool(
    "get_event_summary",
    "One event's money: contract, revenue, spent, profit, budget use, category spend, "
    "received from client, unpaid vendor bills.",
    EventArg, Permission.VIEW, "read",
)  # fmt: skip
def get_event_summary(tc: ToolCtx, a: EventArg) -> dict[str, Any]:
    eid, err = _entity(tc, "event", a.event)
    if err or eid is None:
        return err or {"not_found": "No such event"}
    ev = tc.db.get(Event, eid)
    assert ev is not None
    fin = events_svc.financials(tc.db, tc.ctx.org_id, [ev])[ev.id]
    lines = events_svc.budget_lines(tc.db, tc.ctx, ev)
    over = fin.expenses_paise - ev.budget_paise if ev.budget_paise else None
    tc.turn.cards.append(
        {
            "type": "stats",
            "title": ev.name,
            "items": [
                {"label": "Revenue", "value_paise": fin.revenue_paise},
                {"label": "Spent", "value_paise": fin.expenses_paise},
                {"label": "Profit", "value_paise": fin.profit_paise},
                {"label": "Budget", "value_paise": ev.budget_paise},
            ],
            "link": f"/events/{ev.id}",
        }
    )
    spend = [ln for ln in lines if ln.actual_paise]
    if spend:
        tc.turn.cards.append(
            {
                "type": "bars",
                "title": f"{ev.name} · spending by category",
                "items": [
                    {"label": ln.category_name, "value_paise": ln.actual_paise}
                    for ln in sorted(spend, key=lambda x: -x.actual_paise)
                ],
                "link": f"/transactions?event_id={ev.id}&tab=expenses",
            }
        )
    return {
        "event": ev.name,
        "status": ev.status,
        "date": day(ev.start_date),
        "contract_value": inr(fin.contract_value_paise),
        "revenue_billed": inr(fin.revenue_paise),
        "spent": inr(fin.expenses_paise),
        "profit": inr(fin.profit_paise),
        "budget": inr(ev.budget_paise) if ev.budget_paise else "no budget set",
        "over_budget_by": inr(over) if over and over > 0 else None,
        "under_budget_by": inr(-over) if over is not None and over <= 0 else None,
        "received_from_client": inr(fin.cash_received_paise),
        "still_to_receive": inr(fin.receivable_paise),
        "unpaid_vendor_bills": inr(fin.payable_paise),
        "by_category": [
            {
                "category": ln.category_name,
                "spent": inr(ln.actual_paise),
                "budget": inr(ln.budget_paise) if ln.budget_paise else None,
            }
            for ln in lines
            if ln.actual_paise or ln.budget_paise
        ],
    }


class ListEventsArgs(_A):
    which: Literal["upcoming", "active", "pipeline", "completed", "all"] = "upcoming"
    within_days: int | None = Field(default=None, ge=1, le=366)


@tool(
    "list_events",
    "Events by status/time: upcoming, active, pipeline (enquiries), completed.",
    ListEventsArgs,
    Permission.VIEW,
    "read",
)
def list_events(tc: ToolCtx, a: ListEventsArgs) -> dict[str, Any]:
    today = today_ist()
    q = select(Event).where(Event.org_id == tc.ctx.org_id, Event.status != "cancelled")
    if a.which == "upcoming":
        q = q.where(Event.start_date >= today, Event.status.in_(ACTIVE_STATUSES))
        if a.within_days:
            q = q.where(Event.start_date <= today + timedelta(days=a.within_days))
        q = q.order_by(Event.start_date)
    elif a.which == "active":
        q = q.where(Event.status.in_(ACTIVE_STATUSES)).order_by(Event.start_date)
    elif a.which == "pipeline":
        q = q.where(Event.status.in_(PIPELINE_STATUSES)).order_by(Event.created_at.desc())
    elif a.which == "completed":
        q = q.where(Event.status == "completed").order_by(Event.start_date.desc())
    evs = list(tc.db.scalars(q.limit(15)).all())
    tc.turn.cards.append(
        {
            "type": "table",
            "title": f"{a.which.title()} events",
            "columns": ["Event", "Date", "Status"],
            "rows": [[e.name, day(e.start_date), e.status] for e in evs],
            "links": [f"/events/{e.id}" for e in evs],
        }
    )
    return {
        "events": [{"name": e.name, "date": day(e.start_date), "status": e.status} for e in evs]
    }


class OutstandingArgs(_A):
    side: Literal["receivable", "payable"] = Field(
        description="receivable = clients owe us (Money to Receive); payable = we owe vendors"
    )
    due_within_days: int | None = Field(
        default=None, ge=0, le=366, description="Only bills due within N days (incl. overdue)"
    )
    party: str | None = Field(default=None, description="Only this client/vendor")


@tool(
    "get_outstanding",
    "Money to receive from clients or money to pay vendors, with overdue days and advances.",
    OutstandingArgs, Permission.VIEW, "read",
)  # fmt: skip
def get_outstanding(tc: ToolCtx, a: OutstandingArgs) -> dict[str, Any]:
    data = reports.outstanding(tc.db, tc.ctx, a.side)
    rows = data["rows"]
    if a.party:
        pid, err = _entity(tc, "client" if a.side == "receivable" else "vendor", a.party)
        if err:
            return err
        rows = [r for r in rows if r["party_id"] == pid]
    if a.due_within_days is not None:
        limit = today_ist() + timedelta(days=a.due_within_days)
        rows = [r for r in rows if (r["due_date"] or r["date"]) <= limit]
    total = sum(r["outstanding_paise"] for r in rows)
    by_party: dict[str, int] = {}
    for r in rows:
        by_party[r["party_name"] or "—"] = (
            by_party.get(r["party_name"] or "—", 0) + r["outstanding_paise"]
        )
    title = "Money to receive" if a.side == "receivable" else "Money to pay"
    tc.turn.cards.append(
        {
            "type": "table",
            "title": title,
            "columns": ["Party", "Event", "Due", "Amount"],
            "rows": [
                [
                    r["party_name"],
                    r["event_name"] or "—",
                    day(r["due_date"] or r["date"]),
                    {"paise": r["outstanding_paise"]},
                ]
                for r in rows[:12]
            ],
            "links": [f"/transactions?open={r['txn_id']}" for r in rows[:12]],
            "total_paise": total,
        }
    )
    return {
        "total": inr(total),
        "count": len(rows),
        "by_party": [
            {"name": k, "amount": inr(v)} for k, v in sorted(by_party.items(), key=lambda x: -x[1])
        ][:10],
        "overdue_count": sum(1 for r in rows if r["days_overdue"] > 0),
        "advances_held": inr(data["total_advances_paise"]) if not a.party else None,
    }


class CompareArgs(_A):
    metric: Literal["expenses", "revenue", "profit"] = "expenses"
    month_a: str = Field(description="YYYY-MM")
    month_b: str = Field(description="YYYY-MM")


@tool(
    "compare_months",
    "Compare expenses/revenue/profit between two months, with categories.",
    CompareArgs,
    Permission.VIEW,
    "read",
)
def compare_months(tc: ToolCtx, a: CompareArgs) -> dict[str, Any]:
    out = []
    for m in (a.month_a, a.month_b):
        f, t, label = period_range(tc.db, tc.ctx, None, None, None, m)
        pl = reports.profit_loss(tc.db, tc.ctx, f, t)
        cats = reports.category_breakdown(tc.db, tc.ctx, "expense", f, t)
        out.append((label, pl, {c["name"]: c["amount_paise"] for c in cats}))
    key = {
        "expenses": "total_expenses_paise",
        "revenue": "total_income_paise",
        "profit": "net_profit_paise",
    }[a.metric]
    (la, pa, ca), (lb, pb, cb) = out
    diff = pb[key] - pa[key]
    changes = sorted(
        ((n, cb.get(n, 0) - ca.get(n, 0)) for n in set(ca) | set(cb)), key=lambda x: -abs(x[1])
    )
    tc.turn.cards.append(
        {
            "type": "bars",
            "title": f"{a.metric.title()}: {la} vs {lb}",
            "items": [{"label": la, "value_paise": pa[key]}, {"label": lb, "value_paise": pb[key]}],
        }
    )
    return {
        la: inr(pa[key]),
        lb: inr(pb[key]),
        "difference": inr(diff),
        "direction": "up" if diff > 0 else "down" if diff < 0 else "same",
        "biggest_category_changes": [
            {"category": n, "change": inr(v)} for n, v in changes[:5] if v
        ],
    }


class RankArgs(_A):
    by: Literal["profit", "margin", "revenue", "spent", "over_budget"] = "profit"
    limit: int = Field(default=5, ge=1, le=20)


@tool(
    "compare_events",
    "Rank events by profit, margin, revenue, spending or budget overrun.",
    RankArgs,
    Permission.VIEW,
    "read",
)
def compare_events(tc: ToolCtx, a: RankArgs) -> dict[str, Any]:
    rows = reports.event_profitability(tc.db, tc.ctx)

    def val(r: dict[str, Any]) -> int:
        f = r["financials"]
        return {
            "profit": f["profit_paise"],
            "margin": f["margin_bp"] or -(10**9),
            "revenue": f["revenue_paise"],
            "spent": f["expenses_paise"],
            "over_budget": f["expenses_paise"] - f["budget_paise"]
            if f["budget_paise"]
            else -(10**12),
        }[a.by]

    ranked = sorted(rows, key=val, reverse=True)[: a.limit]
    tc.turn.cards.append(
        {
            "type": "table",
            "title": f"Events by {a.by.replace('_', ' ')}",
            "columns": ["Event", "Revenue", "Spent", "Profit"],
            "rows": [
                [
                    r["name"],
                    {"paise": r["financials"]["revenue_paise"]},
                    {"paise": r["financials"]["expenses_paise"]},
                    {"paise": r["financials"]["profit_paise"]},
                ]
                for r in ranked
            ],
            "links": [f"/events/{r['id']}" for r in ranked],
        }
    )
    return {
        "ranking": [
            {
                "event": r["name"],
                "revenue": inr(r["financials"]["revenue_paise"]),
                "spent": inr(r["financials"]["expenses_paise"]),
                "profit": inr(r["financials"]["profit_paise"]),
                "margin": f"{r['financials']['margin_bp'] / 100:.1f}%"
                if r["financials"]["margin_bp"] is not None
                else None,
            }
            for r in ranked
        ]
    }


class SearchArgs(PeriodArgs):
    text: str | None = Field(default=None, description="Words in description/notes")
    client: str | None = None
    vendor: str | None = None
    category: str | None = None
    kind: Literal["expense", "income", "payment_in", "payment_out", "transfer"] | None = None
    amount: float | None = Field(default=None, description="Exact amount in rupees")
    limit: int = Field(default=10, ge=1, le=25)


@tool(
    "search_transactions",
    "Find recorded entries (to show them, or to pick one to correct/undo). Returns ids.",
    SearchArgs, Permission.VIEW, "read",
)  # fmt: skip
def search_transactions(tc: ToolCtx, a: SearchArgs) -> dict[str, Any]:
    ids: dict[str, uuid.UUID | None] = {}
    for k, q in (("event", a.event), ("client", a.client), ("vendor", a.vendor)):
        rid, err = _entity(tc, k, q)  # type: ignore[arg-type]
        if err:
            return err
        ids[k] = rid
    cid = None
    if a.category:
        cid, err = _entity(tc, "category", a.category)
        if err:
            return err
    f = t = None
    if a.period or a.month or a.date_from:
        f, t, _ = period_range(tc.db, tc.ctx, a.period, a.date_from, a.date_to, a.month)
    amt = drafts.to_paise(a.amount) if a.amount else None
    stmt = txn_svc.list_query(
        tc.ctx,
        kind=[a.kind] if a.kind else None,
        event_id=ids.get("event"),
        client_id=ids.get("client"),
        vendor_id=ids.get("vendor"),
        category_id=cid,
        date_from=f,
        date_to=t,
        q=a.text,
        min_paise=amt,
        max_paise=amt,
    )
    rows = list(tc.db.scalars(stmt.limit(a.limit)).all())
    outs = txn_svc.to_out(tc.db, rows)
    total = sum(o.amount_paise for o in outs if o.status == "confirmed")
    tc.turn.cards.append(
        {
            "type": "table",
            "title": "Entries",
            "columns": ["Date", "Entry", "Amount"],
            "rows": [
                [
                    day(o.txn_date),
                    o.description or o.category_name or txn_svc.KIND_LABEL[o.kind],
                    {"paise": o.amount_paise},
                ]
                for o in outs
            ],
            "links": [f"/transactions?open={o.id}" for o in outs],
        }
    )
    return {
        "count": len(outs),
        "total_of_listed": inr(total),
        "entries": [
            {
                "id": str(o.id),
                "date": o.txn_date.isoformat(),
                "type": txn_svc.KIND_LABEL[o.kind],
                "amount": inr(o.amount_paise),
                "description": o.description,
                "category": o.category_name,
                "party": o.vendor_name or o.client_name,
                "event": o.event_name,
                "status": o.status,
            }
            for o in outs
        ],
    }


class PartyArg(_A):
    name: str
    kind: Literal["client", "vendor"] | None = None


@tool(
    "get_party_history",
    "A client's or vendor's statement: billed, paid, balance, last entries.",
    PartyArg,
    Permission.VIEW,
    "read",
)
def get_party_history(tc: ToolCtx, a: PartyArg) -> dict[str, Any]:
    kinds: list[matching.Kind] = [a.kind] if a.kind else ["client", "vendor"]
    for k in kinds:
        r = matching.resolve(tc.db, tc.ctx, k, a.name)
        if r.status == "ambiguous":
            return {"needs_clarification": f"Which {k}?", "options": [c.name for c in r.candidates]}
        if r.status in ("matched", "suggested") and r.match:
            party: Client | Vendor | None = (
                tc.db.get(Client, r.match.id) if k == "client" else tc.db.get(Vendor, r.match.id)
            )
            assert party is not None
            _focus(tc, k, party.id, party.name)
            st = parties_svc.statement(tc.db, tc.ctx, party)
            last = st.rows[-8:]
            tc.turn.cards.append(
                {
                    "type": "table",
                    "title": f"{party.name} · statement",
                    "columns": ["Date", "Entry", "Billed", "Paid"],
                    "rows": [
                        [
                            day(x.date),
                            x.description,
                            {"paise": x.charged_paise},
                            {"paise": x.settled_paise},
                        ]
                        for x in last
                    ],
                    "link": f"/{k}s/{party.id}",
                }
            )
            return {
                "name": party.name,
                "type": k,
                "total_billed": inr(st.total_charged_paise),
                "total_paid": inr(st.total_settled_paise),
                "balance": inr(st.balance_paise),
                "meaning": (
                    "positive balance = client owes you"
                    if k == "client"
                    else "positive balance = you owe the vendor"
                ),
                "recent": [
                    {
                        "date": x.date.isoformat(),
                        "entry": x.description,
                        "billed": inr(x.charged_paise),
                        "paid": inr(x.settled_paise),
                    }
                    for x in last
                ],
            }
    return {"not_found": f"No client or vendor matching “{a.name}”"}


class ReviewArgs(_A):
    date: str | None = Field(default=None, description="YYYY-MM-DD, default today")


def daily_review_data(db: Session, ctx: OrgContext, on: date) -> dict[str, Any]:
    """Deterministic end-of-day summary (also served directly at /ai/daily-review)."""
    rows = db.execute(
        select(Transaction.kind, func.count(), func.coalesce(func.sum(Transaction.amount_paise), 0))
        .where(
            Transaction.org_id == ctx.org_id,
            Transaction.txn_date == on,
            Transaction.status == "confirmed",
        )
        .group_by(Transaction.kind)
    ).all()
    by = {k: (int(c), int(s)) for k, c, s in rows}
    recv = reports.outstanding(db, ctx, "receivable")
    pay = reports.outstanding(db, ctx, "payable")
    week = on + timedelta(days=7)
    due_recv = [r for r in recv["rows"] if (r["due_date"] or r["date"]) <= week]
    due_pay = [r for r in pay["rows"] if (r["due_date"] or r["date"]) <= week]
    upcoming = list(
        db.scalars(
            select(Event)
            .where(
                Event.org_id == ctx.org_id,
                Event.status.in_(ACTIVE_STATUSES),
                Event.start_date >= on,
                Event.start_date <= on + timedelta(days=14),
            )
            .order_by(Event.start_date)
        ).all()
    )
    active = list(
        db.scalars(
            select(Event).where(Event.org_id == ctx.org_id, Event.status.in_(ACTIVE_STATUSES))
        ).all()
    )
    fins = events_svc.financials(db, ctx.org_id, active)
    warnings = [
        {
            "event": e.name,
            "id": str(e.id),
            "alert": fins[e.id].budget_alert,
            "used": f"{(fins[e.id].budget_used_bp or 0) / 100:.0f}%",
        }
        for e in active
        if fins[e.id].budget_alert != "none"
    ]
    draft_txns = db.scalar(
        select(func.count())
        .select_from(Transaction)
        .where(Transaction.org_id == ctx.org_id, Transaction.status == "draft")
    )
    open_ai = db.scalar(
        select(func.count())
        .select_from(AiDraft)
        .where(
            AiDraft.org_id == ctx.org_id,
            AiDraft.user_id == ctx.user_id,
            AiDraft.status.in_(OPEN_DRAFT),
        )
    )

    def s(kind: str) -> dict[str, Any]:
        c, total = by.get(kind, (0, 0))
        return {"count": c, "total_paise": total, "total": inr(total)}

    return {
        "date": on.isoformat(),
        "income": s("income"),
        "expenses": s("expense"),
        "payments_received": s("payment_in"),
        "payments_made": s("payment_out"),
        "to_receive_this_week": {
            "count": len(due_recv),
            "total": inr(sum(r["outstanding_paise"] for r in due_recv)),
            "total_paise": sum(r["outstanding_paise"] for r in due_recv),
        },
        "to_pay_this_week": {
            "count": len(due_pay),
            "total": inr(sum(r["outstanding_paise"] for r in due_pay)),
            "total_paise": sum(r["outstanding_paise"] for r in due_pay),
        },
        "upcoming_events": [
            {"name": e.name, "id": str(e.id), "date": day(e.start_date)} for e in upcoming
        ],
        "budget_warnings": warnings,
        "draft_entries": int(draft_txns or 0),
        "pending_ai_drafts": int(open_ai or 0),
    }


@tool(
    "get_daily_review",
    "End-of-day summary: today's income/expenses/payments, dues this week, upcoming events, "
    "budget warnings, unfinished drafts.",
    ReviewArgs, Permission.VIEW, "read",
)  # fmt: skip
def get_daily_review(tc: ToolCtx, a: ReviewArgs) -> dict[str, Any]:
    on = drafts._iso(a.date) or today_ist()
    data = daily_review_data(tc.db, tc.ctx, on)
    tc.turn.cards.append({"type": "review", "title": f"Day review · {day(on)}", "data": data})
    return {k: v for k, v in data.items() if k != "date"}


# ---------------------------------------------------------------- draft tools


def _remember(tc: ToolCtx, d: AiDraft) -> dict[str, Any]:
    tc.turn.drafts[str(d.id)] = d
    p = d.payload
    for f in ("event", "client", "vendor", "category"):
        if p.get(f"{f}_id"):
            names = drafts.names_for(tc.db, {f"{f}_id": p[f"{f}_id"]})
            if names.get(f):
                _focus(tc, f, p[f"{f}_id"], names[f])
    return drafts.for_model(tc.db, d)


def _new_draft(tc: ToolCtx, kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    d = drafts.create(
        tc.db,
        tc.ctx,
        kind,
        payload,
        conversation_id=tc.conversation.id if tc.conversation else None,
        source=tc.source,
        batch_id=tc.batch_id,
    )
    return _remember(tc, d)


@tool(
    "draft_transaction",
    "Prepare ONE money entry for the user to review (nothing is saved). Call once per "
    "separate payment/receipt the user mentions.",
    drafts.TxnArgs, Permission.WRITE_TXN, "draft",
)  # fmt: skip
def draft_transaction(tc: ToolCtx, a: drafts.TxnArgs) -> dict[str, Any]:
    if (
        tc.said is not None
        and not tc.side_checked
        and (problem := drafts.wrong_side(tc.db, tc.ctx, a, tc.said))
    ):
        tc.side_checked = True  # once a turn: if the model insists, the user decides
        return {"error": problem}
    p = drafts.build_txn(
        tc.db,
        tc.ctx,
        a,
        prefer_event_id=tc.page_event_id,
        default_event_id=tc.default_event_id,
        said=tc.said,
    )
    return _new_draft(tc, "transaction", p)


@tool(
    "draft_event",
    "Prepare a new event for review.",
    drafts.EventArgs,
    Permission.MANAGE_EVENTS,
    "draft",
)
def draft_event(tc: ToolCtx, a: drafts.EventArgs) -> dict[str, Any]:
    return _new_draft(tc, "event_create", drafts.build_event(tc.db, tc.ctx, a, tc.said))


@tool(
    "draft_event_update",
    "Prepare changes to an event: status, date, budget, venue…",
    drafts.EventUpdateArgs,
    Permission.MANAGE_EVENTS,
    "draft",
)
def draft_event_update(tc: ToolCtx, a: drafts.EventUpdateArgs) -> dict[str, Any]:
    return _new_draft(tc, "event_update", drafts.build_event_update(tc.db, tc.ctx, a, tc.said))


@tool(
    "draft_budget",
    "Prepare a category budget line for an event.",
    drafts.BudgetArgs,
    Permission.MANAGE_EVENTS,
    "draft",
)
def draft_budget(tc: ToolCtx, a: drafts.BudgetArgs) -> dict[str, Any]:
    return _new_draft(tc, "budget", drafts.build_budget(tc.db, tc.ctx, a, tc.said))


@tool(
    "draft_client",
    "Prepare a new client profile.",
    drafts.PartyArgs,
    Permission.MANAGE_PARTIES,
    "draft",
)
def draft_client(tc: ToolCtx, a: drafts.PartyArgs) -> dict[str, Any]:
    return _new_draft(tc, "client_create", drafts.build_party(a, vendor=False))


@tool(
    "draft_vendor",
    "Prepare a new vendor profile.",
    drafts.PartyArgs,
    Permission.MANAGE_PARTIES,
    "draft",
)
def draft_vendor(tc: ToolCtx, a: drafts.PartyArgs) -> dict[str, Any]:
    return _new_draft(tc, "vendor_create", drafts.build_party(a, vendor=True))


@tool(
    "draft_correction",
    "Prepare an undo or a correction of a recorded entry (find it with search_transactions "
    "first). Posted entries are never edited: the old one is reversed.",
    drafts.CorrectionArgs, Permission.REVERSE_TXN, "draft",
)  # fmt: skip
def draft_correction(tc: ToolCtx, a: drafts.CorrectionArgs) -> dict[str, Any]:
    return _new_draft(tc, "correction", drafts.build_correction(tc.db, tc.ctx, a, tc.said))


class UpdateDraftArgs(_A):
    draft_id: uuid.UUID
    changes: drafts.DraftChanges


@tool(
    "update_draft",
    "Change fields of a pending draft (answers to questions, corrections before saving). "
    "For treat_as use 'bill_payment' or 'new_expense'.",
    UpdateDraftArgs, Permission.VIEW, "draft",
)  # fmt: skip
def update_draft(tc: ToolCtx, a: UpdateDraftArgs) -> dict[str, Any]:
    d = drafts.get_own(tc.db, tc.ctx, a.draft_id, lock=True)
    drafts.apply_changes(tc.db, tc.ctx, d, a.changes, tc.said)
    return _remember(tc, d)


class DraftRef(_A):
    draft_id: uuid.UUID


@tool(
    "cancel_draft",
    "Discard a pending draft the user no longer wants.",
    DraftRef,
    Permission.VIEW,
    "draft",
)
def cancel_draft(tc: ToolCtx, a: DraftRef) -> dict[str, Any]:
    d = drafts.get_own(tc.db, tc.ctx, a.draft_id, lock=True)
    drafts.cancel(tc.db, tc.ctx, d)
    tc.turn.drafts[str(d.id)] = d
    return {"cancelled": True, "draft_id": str(d.id)}


# ---------------------------------------------------------------- navigation


Page = Literal[
    "dashboard", "transactions", "events", "event", "clients", "client", "vendors", "vendor",
    "calendar", "reports", "settings", "assistant",
]  # fmt: skip
ReportTab = Literal[
    "overview", "events", "categories", "vendors", "clients", "receivable", "payable", "cashflow"
]
TxnTab = Literal["all", "expenses", "income", "payments", "transfers", "draft"]


class NavArgs(_A):
    page: Page
    event: str | None = None
    client: str | None = None
    vendor: str | None = None
    category: str | None = Field(default=None, description="Transactions: filter by category")
    tab: TxnTab | None = Field(default=None, description="Transactions: which list")
    report: ReportTab | None = None
    text: str | None = Field(default=None, max_length=80, description="Transactions search text")
    download: bool | None = Field(default=None, description="Reports: also download CSV")


@tool(
    "navigate",
    "Open a page of the app for the user, with filters (e.g. an event's catering expenses).",
    NavArgs, Permission.VIEW, "ui",
)  # fmt: skip
def navigate(tc: ToolCtx, a: NavArgs) -> dict[str, Any]:
    params: dict[str, str] = {}
    path = {"dashboard": "/", "assistant": "/assistant"}.get(a.page, f"/{a.page}")
    label: str = a.page
    for kind in ("event", "client", "vendor"):
        q = getattr(a, kind)
        if not q:
            continue
        rid, err = _entity(tc, kind, q)
        if err:
            return err
        assert rid is not None
        name = tc.turn.focus[kind]["name"]
        if a.page in (kind, f"{kind}s") and not (a.page == "event" and (a.category or a.tab)):
            path, label = f"/{kind}s/{rid}", name
        else:
            params[f"{kind}_id"] = str(rid)
            label = f"{label} · {name}"
    if a.page == "event" and (a.category or a.tab) and "event_id" in params:
        path = "/transactions"
    if a.category:
        cid, err = _entity(tc, "category", a.category)
        if err:
            return err
        params["category_id"] = str(cid)
        path = "/transactions"
        label += f" · {tc.turn.focus['category']['name']}"
    if a.tab:
        params["tab"] = a.tab
        path = "/transactions"
    if a.text:
        params["q"] = a.text
    if a.page == "reports" and a.report:
        params["tab"] = a.report
        if a.download:
            params["download"] = "1"
    if a.page in ("event", "client", "vendor") and path == f"/{a.page}":
        return {"error": f"Which {a.page} should I open?"}
    from urllib.parse import urlencode

    href = path + (f"?{urlencode(params)}" if params else "")
    tc.turn.actions.append({"type": "navigate", "path": href, "label": label})
    return {"opened": label}


# ---------------------------------------------------------------- model-facing schema


def _gemini_schema(schema: dict[str, Any], defs: dict[str, Any]) -> dict[str, Any]:
    """Pydantic JSON schema → the OpenAPI subset Gemini function declarations accept."""
    if "$ref" in schema:
        return _gemini_schema(defs[schema["$ref"].split("/")[-1]], defs)
    if "anyOf" in schema:
        opts = [o for o in schema["anyOf"] if o.get("type") != "null"]
        inner: dict[str, Any] = _gemini_schema(opts[0], defs) if opts else {"type": "STRING"}
        if len(opts) < len(schema["anyOf"]):
            inner["nullable"] = True
        if schema.get("description"):
            inner["description"] = schema["description"]
        return inner
    out: dict[str, Any] = {}
    t = schema.get("type")
    if "enum" in schema:
        out["type"] = "STRING"
        out["enum"] = [str(x) for x in schema["enum"]]
    elif "const" in schema:
        out["type"] = "STRING"
        out["enum"] = [str(schema["const"])]
    elif t == "object" or "properties" in schema:
        out["type"] = "OBJECT"
        props = schema.get("properties", {})
        out["properties"] = {k: _gemini_schema(v, defs) for k, v in props.items()}
        if schema.get("required"):
            out["required"] = list(schema["required"])
    elif t == "array":
        out["type"] = "ARRAY"
        out["items"] = _gemini_schema(schema.get("items", {"type": "string"}), defs)
    else:
        out["type"] = {"integer": "INTEGER", "number": "NUMBER", "boolean": "BOOLEAN"}.get(
            t or "string", "STRING"
        )
    if schema.get("description"):
        out["description"] = schema["description"]
    return out


def declarations(ctx: OrgContext) -> list[dict[str, Any]]:
    """Only the tools this user's role may use are shown to the model."""
    out = []
    for t in REGISTRY.values():
        if not drafts.can(ctx, t.perm):
            continue
        js = t.args.model_json_schema()
        params = _gemini_schema(js, js.get("$defs", {}))
        decl: dict[str, Any] = {"name": t.name, "description": t.description}
        if params.get("properties"):
            decl["parameters"] = params
        out.append(decl)
    return out
