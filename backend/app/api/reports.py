import uuid
from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.dates import fy_end, fy_start, today_ist
from app.core.db import get_db
from app.models import Event
from app.services import dashboard, reports
from app.services.common import get_in_org

router = APIRouter()


def _range(db: Session, ctx: OrgContext, d0: date | None, d1: date | None) -> tuple[date, date]:
    m = reports.org_fy_month(db, ctx)
    t = today_ist()
    return d0 or fy_start(t, m), d1 or fy_end(t, m)


@router.get("/dashboard")
def get_dashboard(
    ctx: Ctx,
    period: str = Query("month", pattern="^(today|week|month|fy|custom)$"),
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    if event_id:
        get_in_org(db, Event, event_id, ctx, "Event")
    return dashboard.build(
        db, ctx, period=period, date_from=date_from, date_to=date_to, event_id=event_id
    )


@router.get("/reports/trial-balance")
def trial_balance(
    as_of: date | None = None,
    ctx: OrgContext = require(Permission.VIEW_ACCOUNTING),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    return reports.trial_balance(db, ctx, as_of or today_ist())


@router.get("/reports/profit-loss")
def profit_loss(
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
    ctx: OrgContext = require(Permission.VIEW_ACCOUNTING),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    d0, d1 = _range(db, ctx, date_from, date_to)
    if event_id:
        get_in_org(db, Event, event_id, ctx, "Event")
    return reports.profit_loss(db, ctx, d0, d1, event_id)


@router.get("/reports/balance-sheet")
def balance_sheet(
    as_of: date | None = None,
    ctx: OrgContext = require(Permission.VIEW_ACCOUNTING),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    return reports.balance_sheet(db, ctx, as_of or today_ist())


@router.get("/reports/cash-flow")
def cash_flow(
    date_from: date | None = None,
    date_to: date | None = None,
    ctx: OrgContext = require(Permission.VIEW_ACCOUNTING),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    d0, d1 = _range(db, ctx, date_from, date_to)
    return reports.cash_flow(db, ctx, d0, d1)


@router.get("/reports/categories")
def categories(
    ctx: Ctx,
    kind: str = Query("expense", pattern="^(income|expense)$"),
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> list[dict[str, Any]]:
    d0, d1 = _range(db, ctx, date_from, date_to)
    return reports.category_breakdown(db, ctx, kind, d0, d1, event_id)


@router.get("/reports/parties")
def parties(
    ctx: Ctx,
    party: str = Query("vendor", pattern="^(vendor|client)$"),
    date_from: date | None = None,
    date_to: date | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> list[dict[str, Any]]:
    d0, d1 = _range(db, ctx, date_from, date_to)
    return reports.party_breakdown(db, ctx, party, d0, d1)


@router.get("/reports/outstanding")
def outstanding(
    ctx: Ctx,
    side: str = Query("receivable", pattern="^(receivable|payable)$"),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, Any]:
    return reports.outstanding(db, ctx, side)


@router.get("/reports/events")
def events(
    ctx: Ctx, include_pipeline: bool = False, db: Session = Depends(get_db, scope="function")
) -> list[dict[str, Any]]:
    return reports.event_profitability(db, ctx, include_pipeline)


@router.get("/reports/monthly")
def monthly(
    ctx: Ctx,
    date_from: date | None = None,
    date_to: date | None = None,
    event_id: uuid.UUID | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> list[dict[str, Any]]:
    d0, d1 = _range(db, ctx, date_from, date_to)
    return reports.monthly_series(db, ctx, d0, d1, event_id)


@router.get("/reports/money-accounts")
def money_accounts(
    ctx: Ctx, as_of: date | None = None, db: Session = Depends(get_db, scope="function")
) -> list[dict[str, Any]]:
    return reports.money_accounts(db, ctx, as_of)
