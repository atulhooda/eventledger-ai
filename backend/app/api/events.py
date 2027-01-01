import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.db import get_db
from app.core.errors import NotFound
from app.models import Client, Event, EventTask
from app.models.events import ACTIVE_STATUSES, PIPELINE_STATUSES
from app.schemas.closing import EventClosing
from app.schemas.core import (
    BudgetLineIn,
    EventDetail,
    EventIn,
    EventOut,
    EventPatch,
    TaskIn,
    TaskOut,
    TaskPatch,
)
from app.services import closing
from app.services import events as svc
from app.services.common import get_in_org

router = APIRouter(prefix="/events")


@router.get("", response_model=list[EventOut])
def list_events(
    ctx: Ctx,
    status: str | None = None,
    group: str | None = None,
    q: str | None = None,
    client_id: uuid.UUID | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> list[EventOut]:
    """group: pipeline | active | completed | cancelled"""
    stmt = select(Event).where(Event.org_id == ctx.org_id)
    if status:
        stmt = stmt.where(Event.status == status)
    groups = {
        "pipeline": PIPELINE_STATUSES,
        "active": ACTIVE_STATUSES,
        "completed": ("completed",),
        "cancelled": ("cancelled",),
    }
    if group in groups:
        stmt = stmt.where(Event.status.in_(groups[group]))
    if client_id:
        stmt = stmt.where(Event.client_id == client_id)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.outerjoin(Client, Client.id == Event.client_id).where(
            or_(Event.name.ilike(like), Event.venue.ilike(like), Client.name.ilike(like))
        )
    evs = db.scalars(stmt.order_by(Event.start_date.asc().nulls_last(), Event.name)).all()
    return svc.to_out(db, ctx, list(evs))


@router.post("", response_model=EventDetail, status_code=201)
def create_event(
    body: EventIn,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> EventDetail:
    return svc.detail(db, ctx, svc.create(db, ctx, body))


@router.get("/{event_id}", response_model=EventDetail)
def get_event(
    event_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> EventDetail:
    return svc.detail(db, ctx, get_in_org(db, Event, event_id, ctx, "Event"))


@router.get("/{event_id}/closing", response_model=EventClosing)
def closing_statement(
    event_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> EventClosing:
    """Read-only closing statement: billing, expenses, payments, pending, final profit."""
    return closing.statement(db, ctx, get_in_org(db, Event, event_id, ctx, "Event"))


@router.patch("/{event_id}", response_model=EventDetail)
def patch_event(
    event_id: uuid.UUID,
    body: EventPatch,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> EventDetail:
    ev = svc.update(db, ctx, get_in_org(db, Event, event_id, ctx, "Event"), body)
    return svc.detail(db, ctx, ev)


@router.delete("/{event_id}", status_code=204)
def delete_event(
    event_id: uuid.UUID,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> None:
    svc.delete(db, ctx, get_in_org(db, Event, event_id, ctx, "Event"))


class BudgetsIn(BaseModel):
    lines: list[BudgetLineIn]
    sync_total: bool = True


@router.put("/{event_id}/budgets", response_model=EventDetail)
def put_budgets(
    event_id: uuid.UUID,
    body: BudgetsIn,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> EventDetail:
    ev = get_in_org(db, Event, event_id, ctx, "Event")
    svc.set_budgets(db, ctx, ev, body.lines, body.sync_total)
    return svc.detail(db, ctx, ev)


@router.post("/{event_id}/tasks", response_model=TaskOut, status_code=201)
def add_task(
    event_id: uuid.UUID,
    body: TaskIn,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> EventTask:
    return svc.add_task(db, ctx, get_in_org(db, Event, event_id, ctx, "Event"), body)


def _task(db: Session, ctx: OrgContext, task_id: uuid.UUID) -> EventTask:
    t = db.get(EventTask, task_id)
    if t is None or t.org_id != ctx.org_id:
        raise NotFound("Task not found")
    return t


@router.patch("/tasks/{task_id}", response_model=TaskOut)
def patch_task(
    task_id: uuid.UUID,
    body: TaskPatch,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> EventTask:
    return svc.update_task(db, ctx, _task(db, ctx, task_id), body)


@router.delete("/tasks/{task_id}", status_code=204)
def delete_task(
    task_id: uuid.UUID,
    ctx: OrgContext = require(Permission.MANAGE_EVENTS),
    db: Session = Depends(get_db, scope="function"),
) -> None:
    db.delete(_task(db, ctx, task_id))
