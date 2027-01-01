import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.errors import NotFound
from app.models import AuditLog


def get_in_org[T](
    db: Session, model: type[T], obj_id: uuid.UUID | None, ctx: OrgContext, label: str | None = None
) -> T:
    """Load a row by id *within the caller's org*; anything else is a 404."""
    obj = db.get(model, obj_id) if obj_id else None
    if obj is None or obj.org_id != ctx.org_id:  # type: ignore[attr-defined]
        raise NotFound(f"{label or model.__name__} not found")
    return obj


def snapshot(obj: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for col in inspect(obj).mapper.column_attrs:
        v = getattr(obj, col.key)
        if isinstance(v, uuid.UUID | date | datetime):
            v = str(v)
        elif isinstance(v, str) and len(v) > 2000:
            v = f"<{len(v)} characters>"
        out[col.key] = v
    return out


def audit(
    db: Session, ctx: OrgContext, action: str, entity: Any, before: dict[str, Any] | None = None
) -> None:
    db.add(
        AuditLog(
            org_id=ctx.org_id,
            user_id=ctx.user_id,
            action=action,
            entity_type=entity.__tablename__,
            entity_id=entity.id,
            before=before,
            after=snapshot(entity) if action != "delete" else None,
        )
    )
