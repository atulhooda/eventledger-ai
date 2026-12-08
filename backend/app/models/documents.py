"""Quotations and work orders sent to clients.

These are commercial documents, not accounting entries: they never post to the ledger.
A work order is usually filled from an event's recorded expenses to show the client where
the money went; a quotation is the price offered before the event is confirmed.
"""

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, IdMixin, OrgScoped, TimestampMixin, fk

DOC_KINDS = ("quotation", "work_order")
DOC_STATUSES = ("draft", "sent", "accepted", "rejected")
NUMBER_PREFIX = {"quotation": "QT", "work_order": "WO"}


class ClientDocument(IdMixin, OrgScoped, TimestampMixin, Base):
    __tablename__ = "client_documents"

    kind: Mapped[str] = mapped_column(String(20))
    number: Mapped[str] = mapped_column(String(30))
    status: Mapped[str] = mapped_column(String(12), default="draft", server_default="draft")
    client_id: Mapped[uuid.UUID | None] = fk("clients.id")
    event_id: Mapped[uuid.UUID | None] = fk("events.id", ondelete="SET NULL")
    doc_date: Mapped[date] = mapped_column(Date)
    valid_until: Mapped[date | None] = mapped_column(Date)
    title: Mapped[str | None] = mapped_column(String(200))
    notes: Mapped[str | None] = mapped_column(Text)
    terms: Mapped[str | None] = mapped_column(Text)
    subtotal_paise: Mapped[int] = mapped_column(BigInteger, default=0)
    tax_paise: Mapped[int] = mapped_column(BigInteger, default=0)
    total_paise: Mapped[int] = mapped_column(BigInteger, default=0)
    idempotency_key: Mapped[str | None] = mapped_column(String(100))
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))

    lines: Mapped[list["ClientDocumentLine"]] = relationship(
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="ClientDocumentLine.line_no",
    )

    __table_args__ = (
        UniqueConstraint("org_id", "kind", "number", name="uq_client_doc_number"),
        UniqueConstraint("org_id", "idempotency_key", name="uq_client_doc_idempotency"),
        CheckConstraint("kind IN ('quotation','work_order')", name="kind"),
        CheckConstraint("status IN ('draft','sent','accepted','rejected')", name="status"),
        CheckConstraint(
            "subtotal_paise >= 0 AND tax_paise >= 0 AND total_paise = subtotal_paise + tax_paise",
            name="totals",
        ),
        Index("ix_client_docs_org_kind_date", "org_id", "kind", "doc_date"),
    )


class ClientDocumentLine(IdMixin, OrgScoped, Base):
    __tablename__ = "client_document_lines"

    document_id: Mapped[uuid.UUID] = fk("client_documents.id", nullable=False, ondelete="CASCADE")
    line_no: Mapped[int] = mapped_column(Integer)
    description: Mapped[str] = mapped_column(String(300))
    category: Mapped[str | None] = mapped_column(String(100))
    quantity: Mapped[Decimal] = mapped_column(Numeric(12, 3))
    rate_paise: Mapped[int] = mapped_column(BigInteger)
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    gst_rate_bp: Mapped[int] = mapped_column(Integer, default=0)  # 1800 = 18%
    tax_paise: Mapped[int] = mapped_column(BigInteger, default=0)

    document: Mapped[ClientDocument] = relationship(back_populates="lines")

    __table_args__ = (
        CheckConstraint("quantity > 0", name="quantity"),
        CheckConstraint("rate_paise >= 0 AND amount_paise >= 0 AND tax_paise >= 0", name="money"),
        CheckConstraint("gst_rate_bp BETWEEN 0 AND 2800", name="gst_rate"),
    )
