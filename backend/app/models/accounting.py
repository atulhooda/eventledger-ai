import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, IdMixin, OrgScoped, TimestampMixin, fk

ACCOUNT_TYPES = ("asset", "liability", "equity", "income", "expense")
# Normal balance side per type: assets/expenses are debit-normal.
DEBIT_NORMAL = {"asset", "expense"}


class Account(IdMixin, OrgScoped, TimestampMixin, Base):
    """Chart of accounts. Control accounts are identified by `system_key`."""

    __tablename__ = "accounts"

    code: Mapped[str] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(String(200))
    type: Mapped[str] = mapped_column(String(10))
    # cash | bank | receivable | payable | client_advance | vendor_advance | tax | equity | None
    subtype: Mapped[str | None] = mapped_column(String(30))
    system_key: Mapped[str | None] = mapped_column(String(40))
    is_money_account: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    bank_name: Mapped[str | None] = mapped_column(String(200))
    account_number_last4: Mapped[str | None] = mapped_column(String(4))
    ifsc: Mapped[str | None] = mapped_column(String(11))

    __table_args__ = (
        UniqueConstraint("org_id", "code", name="uq_accounts_org_code"),
        Index(
            "uq_accounts_org_system_key",
            "org_id",
            "system_key",
            unique=True,
            postgresql_where=text("system_key IS NOT NULL"),
        ),
        CheckConstraint("type IN ('asset','liability','equity','income','expense')", name="type"),
        CheckConstraint("NOT is_money_account OR type = 'asset'", name="money_is_asset"),
    )


class TransactionCategory(IdMixin, OrgScoped, TimestampMixin, Base):
    """User-facing category (e.g. Decoration); each maps 1:1 to an income/expense account."""

    __tablename__ = "transaction_categories"

    name: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(10))  # expense | income
    account_id: Mapped[uuid.UUID] = fk("accounts.id", nullable=False)
    icon: Mapped[str | None] = mapped_column(String(40))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")

    __table_args__ = (
        UniqueConstraint("org_id", "kind", "name", name="uq_category_org_kind_name"),
        CheckConstraint("kind IN ('expense','income')", name="kind"),
    )


class JournalEntry(IdMixin, OrgScoped, Base):
    """Immutable once posted (enforced by DB trigger). Corrections are reversal entries."""

    __tablename__ = "journal_entries"

    entry_date: Mapped[date] = mapped_column(Date, index=True)
    voucher_type: Mapped[str] = mapped_column(String(20))
    narration: Mapped[str] = mapped_column(Text)
    source_txn_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), index=True)
    reversal_of_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("journal_entries.id"), unique=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    lines: Mapped[list["JournalLine"]] = relationship(
        back_populates="entry", cascade="save-update, merge", order_by="JournalLine.line_no"
    )

    __table_args__ = (
        CheckConstraint(
            "voucher_type IN ('payment','receipt','contra','sales','purchase','journal')",
            name="voucher_type",
        ),
    )


class JournalLine(IdMixin, OrgScoped, Base):
    __tablename__ = "journal_lines"

    entry_id: Mapped[uuid.UUID] = fk("journal_entries.id", nullable=False)
    line_no: Mapped[int] = mapped_column(BigInteger, default=0)
    account_id: Mapped[uuid.UUID] = fk("accounts.id", nullable=False)
    debit_paise: Mapped[int] = mapped_column(BigInteger, default=0)
    credit_paise: Mapped[int] = mapped_column(BigInteger, default=0)
    # Cost centre and party dimensions
    event_id: Mapped[uuid.UUID | None] = fk("events.id")
    client_id: Mapped[uuid.UUID | None] = fk("clients.id")
    vendor_id: Mapped[uuid.UUID | None] = fk("vendors.id")
    memo: Mapped[str | None] = mapped_column(Text)

    entry: Mapped[JournalEntry] = relationship(back_populates="lines")

    __table_args__ = (
        CheckConstraint("debit_paise >= 0 AND credit_paise >= 0", name="non_negative"),
        CheckConstraint("(debit_paise = 0) <> (credit_paise = 0)", name="exactly_one_side"),
    )


TXN_KINDS = (
    "expense",  # expense / vendor bill (fully, partly or not paid)
    "income",  # income / client bill (fully, partly or not received)
    "payment_in",  # money received from a client (settles receivables, rest = advance)
    "payment_out",  # money paid to a vendor (settles bills, rest = advance)
    "advance_adjust_in",  # apply a client's advance against their receivables
    "advance_adjust_out",  # apply a vendor advance against their bills
    "transfer",  # between own cash/bank accounts
    "refund_out",  # refund to a client out of their advance
    "refund_in",  # refund from a vendor out of our advance
    "opening_balance",  # opening cash/bank balance
)
TXN_STATUSES = ("draft", "confirmed", "reversed")
PAYMENT_METHODS = ("cash", "upi", "bank_transfer", "cheque", "card", "other")

_kinds = ",".join(f"'{k}'" for k in TXN_KINDS)
_methods = ",".join(f"'{m}'" for m in PAYMENT_METHODS)


class Transaction(IdMixin, OrgScoped, TimestampMixin, Base):
    """The business-level record the user sees. Confirming one posts a journal entry."""

    __tablename__ = "transactions"

    kind: Mapped[str] = mapped_column(String(25))
    status: Mapped[str] = mapped_column(String(10), default="draft")
    txn_date: Mapped[date] = mapped_column(Date)
    due_date: Mapped[date | None] = mapped_column(Date)
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    tax_paise: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    # For expense/income: the part settled in cash/bank at the time of recording.
    upfront_paid_paise: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    category_id: Mapped[uuid.UUID | None] = fk("transaction_categories.id")
    event_id: Mapped[uuid.UUID | None] = fk("events.id")
    client_id: Mapped[uuid.UUID | None] = fk("clients.id")
    vendor_id: Mapped[uuid.UUID | None] = fk("vendors.id")
    money_account_id: Mapped[uuid.UUID | None] = fk("accounts.id")
    to_money_account_id: Mapped[uuid.UUID | None] = fk("accounts.id")
    payment_method: Mapped[str | None] = mapped_column(String(20))
    reference: Mapped[str | None] = mapped_column(String(100))
    gstin: Mapped[str | None] = mapped_column(String(15))
    invoice_number: Mapped[str | None] = mapped_column(String(50))
    description: Mapped[str | None] = mapped_column(String(300))
    notes: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(20), default="manual", server_default="manual")
    idempotency_key: Mapped[str | None] = mapped_column(String(100))
    journal_entry_id: Mapped[uuid.UUID | None] = fk("journal_entries.id")
    reversal_entry_id: Mapped[uuid.UUID | None] = fk("journal_entries.id")
    reversal_reason: Mapped[str | None] = mapped_column(Text)
    corrects_id: Mapped[uuid.UUID | None] = fk("transactions.id")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("org_id", "idempotency_key", name="uq_txn_org_idempotency"),
        CheckConstraint(f"kind IN ({_kinds})", name="kind"),
        CheckConstraint("status IN ('draft','confirmed','reversed')", name="status"),
        CheckConstraint(f"payment_method IS NULL OR payment_method IN ({_methods})", name="method"),
        CheckConstraint("amount_paise > 0", name="amount_positive"),
        CheckConstraint("tax_paise >= 0 AND tax_paise <= amount_paise", name="tax_range"),
        CheckConstraint(
            "upfront_paid_paise >= 0 AND upfront_paid_paise <= amount_paise", name="upfront_range"
        ),
        CheckConstraint(
            "status = 'draft' OR journal_entry_id IS NOT NULL", name="posted_has_entry"
        ),
        Index("ix_txn_org_date", "org_id", "txn_date"),
        Index("ix_txn_org_kind_status", "org_id", "kind", "status"),
    )


class PaymentAllocation(IdMixin, OrgScoped, TimestampMixin, Base):
    """Links a payment (or advance adjustment) to the bill/income it settles."""

    __tablename__ = "payment_allocations"

    payment_txn_id: Mapped[uuid.UUID] = fk("transactions.id", nullable=False)
    target_txn_id: Mapped[uuid.UUID] = fk("transactions.id", nullable=False)
    amount_paise: Mapped[int] = mapped_column(BigInteger)

    __table_args__ = (
        UniqueConstraint("payment_txn_id", "target_txn_id", name="uq_alloc_pair"),
        CheckConstraint("amount_paise > 0", name="amount_positive"),
    )
