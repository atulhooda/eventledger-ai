import uuid
from datetime import date

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, IdMixin, OrgScoped, TimestampMixin, fk

EVENT_STATUSES = (
    "enquiry",
    "discussion",
    "quotation_sent",
    "negotiation",
    "confirmed",
    "planning",
    "upcoming",
    "ongoing",
    "completed",
    "cancelled",
)
PIPELINE_STATUSES = ("enquiry", "discussion", "quotation_sent", "negotiation")
ACTIVE_STATUSES = ("confirmed", "planning", "upcoming", "ongoing")
EVENT_TYPES = (
    "wedding",
    "corporate",
    "birthday",
    "exhibition",
    "concert",
    "conference",
    "private",
    "other",
)

_status_list = ",".join(f"'{s}'" for s in EVENT_STATUSES)


class Event(IdMixin, OrgScoped, TimestampMixin, Base):
    """An event is both a project and the accounting cost centre."""

    __tablename__ = "events"

    name: Mapped[str] = mapped_column(String(200))
    aliases: Mapped[list[str]] = mapped_column(
        ARRAY(String(100)), default=list, server_default="{}"
    )
    event_type: Mapped[str] = mapped_column(String(30), default="other")
    status: Mapped[str] = mapped_column(String(20), default="enquiry")
    client_id: Mapped[uuid.UUID | None] = fk("clients.id")
    start_date: Mapped[date | None] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date)
    venue: Mapped[str | None] = mapped_column(String(300))
    city: Mapped[str | None] = mapped_column(String(100))
    guest_count: Mapped[int | None] = mapped_column(Integer)
    contract_value_paise: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    budget_paise: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    notes: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint(f"status IN ({_status_list})", name="status"),
        CheckConstraint("contract_value_paise >= 0 AND budget_paise >= 0", name="money"),
        CheckConstraint(
            "end_date IS NULL OR start_date IS NULL OR end_date >= start_date", name="dates"
        ),
        Index("ix_events_org_start", "org_id", "start_date"),
    )


class EventBudget(IdMixin, OrgScoped, TimestampMixin, Base):
    """Estimated spend per expense category for one event."""

    __tablename__ = "event_budgets"

    event_id: Mapped[uuid.UUID] = fk("events.id", nullable=False, ondelete="CASCADE")
    category_id: Mapped[uuid.UUID] = fk("transaction_categories.id", nullable=False)
    amount_paise: Mapped[int] = mapped_column(BigInteger)

    __table_args__ = (
        UniqueConstraint("event_id", "category_id", name="uq_event_budget_category"),
        CheckConstraint("amount_paise >= 0", name="amount"),
    )


class EventTask(IdMixin, OrgScoped, TimestampMixin, Base):
    __tablename__ = "event_tasks"

    event_id: Mapped[uuid.UUID] = fk("events.id", nullable=False, ondelete="CASCADE")
    title: Mapped[str] = mapped_column(String(300))
    due_date: Mapped[date | None] = mapped_column(Date)
    assignee_name: Mapped[str | None] = mapped_column(String(200))
    is_done: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    sort_order: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
