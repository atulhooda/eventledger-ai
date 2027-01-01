import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, column_property, mapped_column

from app.models.base import Base, IdMixin, OrgScoped, TimestampMixin

ROLES = ("owner", "manager", "accountant")


class Organization(IdMixin, TimestampMixin, Base):
    __tablename__ = "organizations"

    name: Mapped[str] = mapped_column(String(200))
    legal_name: Mapped[str | None] = mapped_column(String(200))
    gstin: Mapped[str | None] = mapped_column(String(15))
    phone: Mapped[str | None] = mapped_column(String(20))
    email: Mapped[str | None] = mapped_column(String(200))
    address: Mapped[str | None] = mapped_column(Text)
    # The business's own logo for quotations and work orders: a small PNG/JPEG/WebP data URL.
    logo_data_url: Mapped[str | None] = mapped_column(Text, deferred=True)
    city: Mapped[str | None] = mapped_column(String(100))
    state: Mapped[str | None] = mapped_column(String(100))
    fy_start_month: Mapped[int] = mapped_column(Integer, default=4, server_default="4")
    gst_registered: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    default_language: Mapped[str] = mapped_column(String(5), default="en", server_default="en")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    has_logo: Mapped[bool] = column_property(logo_data_url.isnot(None))

    __table_args__ = (
        CheckConstraint("fy_start_month BETWEEN 1 AND 12", name="fy_month"),
        CheckConstraint("default_language IN ('en','hi','mr')", name="language"),
    )


class User(TimestampMixin, Base):
    """Mirror of a Supabase auth user. `id` is the Supabase `sub` claim."""

    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    full_name: Mapped[str | None] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(20))
    preferred_language: Mapped[str] = mapped_column(String(5), default="en", server_default="en")


class OrganizationMembership(IdMixin, OrgScoped, TimestampMixin, Base):
    __tablename__ = "organization_memberships"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(20))

    __table_args__ = (
        UniqueConstraint("org_id", "user_id", name="uq_membership_org_user"),
        CheckConstraint("role IN ('owner','manager','accountant')", name="role"),
    )


class AuditLog(IdMixin, OrgScoped, Base):
    __tablename__ = "audit_logs"

    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    action: Mapped[str] = mapped_column(String(50))
    entity_type: Mapped[str] = mapped_column(String(50), index=True)
    entity_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )
