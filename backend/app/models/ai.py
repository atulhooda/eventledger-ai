"""AI assistant persistence: conversations, messages, drafts, documents and usage.

Everything is org-scoped, and conversations/drafts are also private to the user who made
them. A draft is the *only* way the assistant can propose a business change; it becomes
real only when that user confirms the exact version they reviewed.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, IdMixin, OrgScoped, TimestampMixin, fk

DRAFT_KINDS = (
    "transaction",
    "correction",
    "event_create",
    "event_update",
    "budget",
    "client_create",
    "vendor_create",
)
DRAFT_STATUSES = ("needs_info", "ready", "confirmed", "cancelled", "failed")
OPEN_DRAFT = ("needs_info", "ready")


class AiConversation(IdMixin, OrgScoped, TimestampMixin, Base):
    __tablename__ = "ai_conversations"

    user_id: Mapped[uuid.UUID] = fk("users.id", nullable=False, ondelete="CASCADE")
    mode: Mapped[str] = mapped_column(String(20), default="chat")  # chat | daily | review
    title: Mapped[str | None] = mapped_column(String(200))
    language: Mapped[str | None] = mapped_column(String(10))
    summary: Mapped[str | None] = mapped_column(Text)  # older turns, folded
    # Short-term memory: focus entities, drafts awaiting a yes/no and their versions.
    state: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")


class AiMessage(IdMixin, OrgScoped, Base):
    __tablename__ = "ai_messages"
    __table_args__ = (
        UniqueConstraint("conversation_id", "client_key", name="uq_ai_msg_client_key"),
    )

    conversation_id: Mapped[uuid.UUID] = fk(
        "ai_conversations.id", nullable=False, ondelete="CASCADE"
    )
    seq: Mapped[int] = mapped_column(Integer)
    role: Mapped[str] = mapped_column(String(12))  # user | assistant
    text: Mapped[str] = mapped_column(Text, default="")
    # Raw provider contents for this turn (assistant rows only), replayed verbatim as history
    # so Gemini thought signatures survive.
    llm_contents: Mapped[list[Any] | None] = mapped_column(JSONB)
    # What the UI renders: drafts, cards, navigation, language, source, transcript, …
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    client_key: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AiDraft(IdMixin, OrgScoped, TimestampMixin, Base):
    __tablename__ = "ai_drafts"

    user_id: Mapped[uuid.UUID] = fk("users.id", nullable=False, ondelete="CASCADE")
    conversation_id: Mapped[uuid.UUID | None] = fk("ai_conversations.id", ondelete="SET NULL")
    batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    document_id: Mapped[uuid.UUID | None] = fk("ai_documents.id", ondelete="SET NULL")
    kind: Mapped[str] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(20), default="chat")  # chat | daily | receipt
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    issues: Mapped[list[Any]] = mapped_column(JSONB, default=list, server_default="[]")
    version: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(12), default="needs_info", index=True)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error: Mapped[str | None] = mapped_column(Text)
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_version: Mapped[int | None] = mapped_column(Integer)


class AiDocument(IdMixin, OrgScoped, TimestampMixin, Base):
    """An uploaded receipt / invoice / screenshot. Stored privately; never public."""

    __tablename__ = "ai_documents"
    __table_args__ = (UniqueConstraint("org_id", "sha256", name="uq_ai_doc_org_sha256"),)

    uploaded_by: Mapped[uuid.UUID] = fk("users.id", nullable=False)
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(100))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    storage_key: Mapped[str] = mapped_column(String(500))
    extracted: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(12), default="uploaded")  # uploaded|extracted|failed
    transaction_id: Mapped[uuid.UUID | None] = fk("transactions.id", ondelete="SET NULL")


class AiUsageEvent(IdMixin, OrgScoped, Base):
    __tablename__ = "ai_usage_events"

    user_id: Mapped[uuid.UUID | None] = fk("users.id", ondelete="SET NULL")
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    provider: Mapped[str] = mapped_column(String(20))  # sarvam | gemini | offline | engageo
    operation: Mapped[str] = mapped_column(String(20))  # stt | tts | llm | vision | turn | action
    model: Mapped[str | None] = mapped_column(String(60))
    audio_ms: Mapped[int] = mapped_column(Integer, default=0)
    chars: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    success: Mapped[bool] = mapped_column(Boolean, default=True)
    error_code: Mapped[str | None] = mapped_column(String(60))
    is_voice: Mapped[bool] = mapped_column(Boolean, default=False)
    # Estimated cost in millionths of a rupee (integer; computed with Decimal from config).
    cost_micro_inr: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


__all__ = [
    "DRAFT_KINDS",
    "DRAFT_STATUSES",
    "OPEN_DRAFT",
    "AiConversation",
    "AiDocument",
    "AiDraft",
    "AiMessage",
    "AiUsageEvent",
]
