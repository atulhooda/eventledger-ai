"""Quotations and work orders. Documents only: nothing here posts to the ledger."""

import re
import uuid
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.auth import OrgContext, Permission
from app.core.dates import today_ist
from app.core.errors import Conflict, Forbidden, ValidationFailed
from app.models import (
    Client,
    ClientDocument,
    ClientDocumentLine,
    Event,
    Organization,
    Transaction,
    TransactionCategory,
)
from app.models.documents import NUMBER_PREFIX
from app.models.events import PIPELINE_STATUSES
from app.schemas.documents import (
    DocIn,
    DocLineIn,
    DocLineOut,
    DocOut,
    DocPatch,
    DocStatusIn,
    DocSummary,
    ExpenditureLine,
    PartyBlock,
)
from app.services import events as event_svc
from app.services.common import audit, get_in_org, snapshot

LOCKED = ("accepted", "rejected")


# ---------------------------------------------------------------- money


def line_money(
    quantity: Decimal, rate_paise: int, gst_rate_bp: int, days: Decimal = Decimal(1)
) -> tuple[int, int]:
    """(amount, tax) in paise: quantity x days x rate. Integer paise, half-up rounding,
    tax per line."""
    amount = int((quantity * days * rate_paise).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    tax = (amount * gst_rate_bp + 5000) // 10000
    return amount, tax


def _set_lines(doc: ClientDocument, lines: list[DocLineIn]) -> None:
    doc.lines.clear()
    subtotal = tax_total = 0
    for i, li in enumerate(lines, start=1):
        amount, tax = line_money(li.quantity, li.rate_paise, li.gst_rate_bp, li.days)
        doc.lines.append(
            ClientDocumentLine(
                org_id=doc.org_id,
                line_no=i,
                description=li.description,
                category=li.category,
                quantity=li.quantity,
                rate_paise=li.rate_paise,
                amount_paise=amount,
                gst_rate_bp=li.gst_rate_bp,
                tax_paise=tax,
                line_date=li.line_date,
                bill_no=li.bill_no,
                venue=li.venue,
                details=li.details,
                days=li.days,
            )
        )
        subtotal += amount
        tax_total += tax
    doc.subtotal_paise = subtotal
    doc.tax_paise = tax_total
    doc.total_paise = subtotal + tax_total


# ---------------------------------------------------------------- helpers


def _next_number(db: Session, ctx: OrgContext, kind: str) -> str:
    # Serialise numbering per business: lock the organization row for this transaction.
    db.execute(select(Organization.id).where(Organization.id == ctx.org_id).with_for_update())
    prefix = NUMBER_PREFIX[kind]
    pat = re.compile(rf"^{prefix}-(\d+)$")
    highest = 0
    for n in db.scalars(
        select(ClientDocument.number).where(
            ClientDocument.org_id == ctx.org_id, ClientDocument.kind == kind
        )
    ):
        m = pat.match(n)
        if m:
            highest = max(highest, int(m.group(1)))
    return f"{prefix}-{highest + 1:04d}"


def _link_event_client(
    db: Session, ctx: OrgContext, doc: ClientDocument, client_id: uuid.UUID | None,
    event_id: uuid.UUID | None,
) -> None:  # fmt: skip
    if event_id is not None:
        ev = get_in_org(db, Event, event_id, ctx, "Event")
        doc.event_id = ev.id
        if client_id is None and doc.client_id is None and ev.client_id:
            doc.client_id = ev.client_id
    if client_id is not None:
        doc.client_id = get_in_org(db, Client, client_id, ctx, "Client").id


def _check_dates(doc: ClientDocument) -> None:
    if doc.valid_until and doc.valid_until < doc.doc_date:
        raise ValidationFailed("'Valid until' cannot be before the document date")


# ---------------------------------------------------------------- commands


def create(
    db: Session, ctx: OrgContext, data: DocIn, idempotency_key: str | None = None
) -> tuple[ClientDocument, bool]:
    if idempotency_key:
        prior = db.scalar(
            select(ClientDocument).where(
                ClientDocument.org_id == ctx.org_id,
                ClientDocument.idempotency_key == idempotency_key,
            )
        )
        if prior is not None:
            return prior, False
    doc = ClientDocument(
        org_id=ctx.org_id,
        kind=data.kind,
        status="draft",
        doc_date=data.doc_date or today_ist(),
        valid_until=data.valid_until if data.kind == "quotation" else None,
        title=(data.title or "").strip() or None,
        venue=(data.venue or "").strip() or None,
        notes=data.notes,
        terms=data.terms,
        idempotency_key=idempotency_key,
        created_by=ctx.user_id,
    )
    _link_event_client(db, ctx, doc, data.client_id, data.event_id)
    _check_dates(doc)
    doc.number = _next_number(db, ctx, data.kind)
    _set_lines(doc, data.lines)
    db.add(doc)
    try:
        db.flush()
    except IntegrityError as e:
        raise Conflict("Another document was created at the same moment. Try again.") from e
    audit(db, ctx, "create", doc)
    return doc, True


def update(db: Session, ctx: OrgContext, doc: ClientDocument, patch: DocPatch) -> ClientDocument:
    if doc.status in LOCKED:
        raise Conflict(
            f"This {_label(doc)} is {doc.status} and locked. Duplicate it to make changes."
        )
    before = snapshot(doc)
    fields = patch.model_fields_set
    if patch.clear_event:
        doc.event_id = None
    if patch.clear_client:
        doc.client_id = None
    _link_event_client(
        db,
        ctx,
        doc,
        patch.client_id if "client_id" in fields else None,
        patch.event_id if "event_id" in fields else None,
    )
    if patch.doc_date is not None:
        doc.doc_date = patch.doc_date
    if patch.clear_valid_until:
        doc.valid_until = None
    elif patch.valid_until is not None and doc.kind == "quotation":
        doc.valid_until = patch.valid_until
    for name in ("title", "venue", "notes", "terms"):
        if name in fields:
            v = getattr(patch, name)
            setattr(doc, name, (v or "").strip() or None)
    if patch.lines is not None:
        _set_lines(doc, patch.lines)
    _check_dates(doc)
    db.flush()
    audit(db, ctx, "update", doc, before)
    return doc


def set_status(
    db: Session, ctx: OrgContext, doc: ClientDocument, data: DocStatusIn
) -> ClientDocument:
    before = snapshot(doc)
    doc.status = data.status
    if data.apply_to_event and doc.kind == "quotation" and doc.event_id:
        if not ctx.can(Permission.MANAGE_EVENTS):
            raise Forbidden(f"Your role ({ctx.role}) cannot change events")
        ev = get_in_org(db, Event, doc.event_id, ctx, "Event")
        ev_before = snapshot(ev)
        changed = False
        if data.status == "accepted":
            ev.contract_value_paise = doc.total_paise
            if ev.status in PIPELINE_STATUSES:
                ev.status = "confirmed"
            changed = True
        elif data.status == "sent" and ev.status in ("enquiry", "discussion"):
            ev.status = "quotation_sent"
            changed = True
        if changed:
            db.flush()
            audit(db, ctx, "update", ev, ev_before)
    db.flush()
    audit(db, ctx, "update", doc, before)
    return doc


def delete(db: Session, ctx: OrgContext, doc: ClientDocument) -> None:
    if doc.status == "accepted":
        raise Conflict(f"An accepted {_label(doc)} is kept for the record and cannot be deleted.")
    audit(db, ctx, "delete", doc, snapshot(doc))
    db.delete(doc)
    db.flush()


def duplicate(
    db: Session, ctx: OrgContext, doc: ClientDocument, kind: str | None
) -> ClientDocument:
    new_kind = kind or doc.kind
    data = DocIn(
        kind=new_kind,
        client_id=doc.client_id,
        event_id=doc.event_id,
        title=doc.title,
        venue=doc.venue,
        notes=doc.notes,
        terms=doc.terms,
        lines=[
            DocLineIn(
                description=li.description,
                category=li.category,
                quantity=li.quantity,
                rate_paise=li.rate_paise,
                gst_rate_bp=li.gst_rate_bp,
                line_date=li.line_date,
                bill_no=li.bill_no,
                venue=li.venue,
                details=li.details,
                days=li.days,
            )
            for li in doc.lines
        ],
    )
    new, _ = create(db, ctx, data)
    return new


def _label(doc: ClientDocument) -> str:
    return "quotation" if doc.kind == "quotation" else "work order"


# ---------------------------------------------------------------- work order fill


def expenditure_lines(
    db: Session, ctx: OrgContext, event: Event, group: str = "category"
) -> list[ExpenditureLine]:
    """The event's confirmed expenses (vendor bills and spends), for a client work order.
    Reversed entries are excluded; corrections appear as their replacement entries."""
    rows = db.execute(
        select(Transaction, TransactionCategory.name)
        .outerjoin(TransactionCategory, TransactionCategory.id == Transaction.category_id)
        .where(
            Transaction.org_id == ctx.org_id,
            Transaction.event_id == event.id,
            Transaction.kind == "expense",
            Transaction.status == "confirmed",
        )
        .order_by(Transaction.txn_date, Transaction.created_at)
    ).all()
    if group == "item":
        return [
            ExpenditureLine(
                description=(t.description or cat or "Expense")[:300],
                category=cat,
                rate_paise=t.amount_paise,
                line_date=t.txn_date,
                bill_no=(t.invoice_number or None) and t.invoice_number[:60],
                venue=(event.venue or None) and event.venue[:300],
            )
            for t, cat in rows
        ]
    totals: dict[str, int] = {}
    for t, cat in rows:
        key = cat or "Other expenses"
        totals[key] = totals.get(key, 0) + t.amount_paise
    return [ExpenditureLine(description=k, category=k, rate_paise=v) for k, v in totals.items()]


# ---------------------------------------------------------------- read models


def _names(
    db: Session, docs: list[ClientDocument]
) -> tuple[dict[uuid.UUID, str], dict[uuid.UUID, str]]:
    cids = {d.client_id for d in docs if d.client_id}
    eids = {d.event_id for d in docs if d.event_id}
    clients = (
        {i: n for i, n in db.execute(select(Client.id, Client.name).where(Client.id.in_(cids)))}
        if cids
        else {}
    )
    events = (
        {i: n for i, n in db.execute(select(Event.id, Event.name).where(Event.id.in_(eids)))}
        if eids
        else {}
    )
    return clients, events


def summaries(db: Session, docs: list[ClientDocument]) -> list[DocSummary]:
    clients, events = _names(db, docs)
    return [
        DocSummary(
            id=d.id,
            kind=d.kind,
            number=d.number,
            status=d.status,
            client_id=d.client_id,
            client_name=clients.get(d.client_id) if d.client_id else None,
            event_id=d.event_id,
            event_name=events.get(d.event_id) if d.event_id else None,
            doc_date=d.doc_date,
            valid_until=d.valid_until,
            title=d.title,
            subtotal_paise=d.subtotal_paise,
            tax_paise=d.tax_paise,
            total_paise=d.total_paise,
            created_at=d.created_at,
            updated_at=d.updated_at,
        )
        for d in docs
    ]


def detail(db: Session, ctx: OrgContext, doc: ClientDocument) -> DocOut:
    base = summaries(db, [doc])[0]
    org = db.get(Organization, ctx.org_id)
    assert org is not None
    business = PartyBlock(
        name=org.legal_name or org.name,
        phone=org.phone,
        email=org.email,
        address=org.address,
        city=org.city,
        state=org.state,
        gstin=org.gstin,
    )
    client = None
    if doc.client_id:
        c = db.get(Client, doc.client_id)
        if c is not None:
            client = PartyBlock(
                name=c.name,
                company=c.company,
                phone=c.phone,
                email=c.email,
                address=c.address,
                city=c.city,
                gstin=c.gstin,
            )
    received = None
    event_date = None
    if doc.event_id:
        ev = db.get(Event, doc.event_id)
        if ev is not None:
            event_date = ev.start_date
            if doc.kind == "work_order":
                fin = event_svc.financials(db, ctx.org_id, [ev])[ev.id]
                received = fin.cash_received_paise
    return DocOut(
        **base.model_dump(),
        venue=doc.venue,
        event_date=event_date,
        notes=doc.notes,
        terms=doc.terms,
        lines=[
            DocLineOut(
                id=li.id,
                line_no=li.line_no,
                description=li.description,
                category=li.category,
                quantity=float(li.quantity),
                rate_paise=li.rate_paise,
                amount_paise=li.amount_paise,
                gst_rate_bp=li.gst_rate_bp,
                tax_paise=li.tax_paise,
                line_date=li.line_date,
                bill_no=li.bill_no,
                venue=li.venue,
                details=li.details,
                days=float(li.days),
            )
            for li in doc.lines
        ],
        business=business,
        client=client,
        received_paise=received,
    )
