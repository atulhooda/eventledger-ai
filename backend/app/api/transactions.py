import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.db import get_db
from app.core.errors import ValidationFailed
from app.models import Account, JournalEntry, JournalLine, Transaction
from app.schemas.transactions import ReverseIn, TxnIn, TxnOut, TxnPage, TxnPatch
from app.services import transactions as svc
from app.services.common import get_in_org

router = APIRouter(prefix="/transactions")

IdemKey = Annotated[str | None, Header(alias="Idempotency-Key", max_length=100)]


def _one(db: Session, t: Transaction, dups: bool = False, ctx: OrgContext | None = None) -> TxnOut:
    out = svc.to_out(db, [t])[0]
    if dups and ctx is not None:
        out.possible_duplicates = svc.find_duplicates(db, ctx, t)
    return out


@router.get("", response_model=TxnPage)
def list_transactions(
    ctx: Ctx,
    kind: Annotated[list[str] | None, Query()] = None,
    status: str | None = None,
    event_id: uuid.UUID | None = None,
    client_id: uuid.UUID | None = None,
    vendor_id: uuid.UUID | None = None,
    category_id: uuid.UUID | None = None,
    money_account_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    q: str | None = None,
    min_paise: int | None = None,
    max_paise: int | None = None,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> TxnPage:
    stmt = svc.list_query(
        ctx,
        kind=kind,
        status=status,
        event_id=event_id,
        client_id=client_id,
        vendor_id=vendor_id,
        category_id=category_id,
        money_account_id=money_account_id,
        date_from=date_from,
        date_to=date_to,
        q=q,
        min_paise=min_paise,
        max_paise=max_paise,
    )
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    total_sum = db.scalar(svc.sum_query(stmt)) or 0
    rows = db.scalars(
        stmt.order_by(Transaction.txn_date.desc(), Transaction.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return TxnPage(items=svc.to_out(db, list(rows)), total=total, sum_paise=int(total_sum))


@router.post("", response_model=TxnOut, status_code=201)
def create_transaction(
    body: TxnIn,
    response: Response,
    idempotency_key: IdemKey = None,
    ctx: OrgContext = require(Permission.WRITE_TXN),
    db: Session = Depends(get_db),
) -> TxnOut:
    t, created = svc.create(db, ctx, body, idempotency_key)
    if not created:
        response.status_code = 200
    return _one(db, t, dups=created, ctx=ctx)


class BulkIn(BaseModel):
    items: list[TxnIn] = Field(min_length=1, max_length=500)
    batch_key: str | None = Field(default=None, max_length=60)


class BulkOut(BaseModel):
    created: int
    items: list[TxnOut]


@router.post("/bulk", response_model=BulkOut, status_code=201)
def bulk_create(
    body: BulkIn, ctx: OrgContext = require(Permission.WRITE_TXN), db: Session = Depends(get_db)
) -> BulkOut:
    """Bulk import: all-or-nothing. Items default to drafts unless status='confirmed'."""
    out, created = [], 0
    for i, item in enumerate(body.items):
        if "status" not in item.model_fields_set:
            item.status = "draft"
        key = f"{body.batch_key}:{i}" if body.batch_key else None
        try:
            t, was_new = svc.create(db, ctx, item, key, source="import")
        except ValidationFailed as e:
            raise ValidationFailed(f"Row {i + 1}: {e.message}") from e
        created += int(was_new)
        out.append(t)
    return BulkOut(created=created, items=svc.to_out(db, out))


@router.get("/open-bills", response_model=list[TxnOut])
def open_bills(
    ctx: Ctx,
    kind: str = Query(pattern="^(income|expense)$"),
    client_id: uuid.UUID | None = None,
    vendor_id: uuid.UUID | None = None,
    db: Session = Depends(get_db),
) -> list[TxnOut]:
    return svc.open_bills(db, ctx, kind=kind, client_id=client_id, vendor_id=vendor_id)


@router.get("/{txn_id}", response_model=TxnOut)
def get_transaction(txn_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db)) -> TxnOut:
    return _one(db, get_in_org(db, Transaction, txn_id, ctx, "Transaction"))


@router.patch("/{txn_id}", response_model=TxnOut)
def patch_transaction(
    txn_id: uuid.UUID,
    body: TxnPatch,
    ctx: OrgContext = require(Permission.WRITE_TXN),
    db: Session = Depends(get_db),
) -> TxnOut:
    t = svc.update_draft(db, ctx, get_in_org(db, Transaction, txn_id, ctx, "Transaction"), body)
    return _one(db, t)


@router.delete("/{txn_id}", status_code=204)
def delete_transaction(
    txn_id: uuid.UUID,
    ctx: OrgContext = require(Permission.WRITE_TXN),
    db: Session = Depends(get_db),
) -> None:
    svc.delete_draft(db, ctx, get_in_org(db, Transaction, txn_id, ctx, "Transaction"))


@router.post("/{txn_id}/confirm", response_model=TxnOut)
def confirm_transaction(
    txn_id: uuid.UUID,
    ctx: OrgContext = require(Permission.WRITE_TXN),
    db: Session = Depends(get_db),
) -> TxnOut:
    t = svc.confirm(db, ctx, get_in_org(db, Transaction, txn_id, ctx, "Transaction"))
    return _one(db, t)


@router.post("/{txn_id}/reverse", response_model=TxnOut)
def reverse_transaction(
    txn_id: uuid.UUID,
    body: ReverseIn,
    ctx: OrgContext = require(Permission.REVERSE_TXN),
    db: Session = Depends(get_db),
) -> TxnOut:
    t = svc.reverse(
        db, ctx, get_in_org(db, Transaction, txn_id, ctx, "Transaction"), body.reason, body.on
    )
    return _one(db, t)


class CorrectIn(BaseModel):
    reason: str = Field(min_length=2, max_length=500)
    data: TxnIn


@router.post("/{txn_id}/correct", response_model=TxnOut, status_code=201)
def correct_transaction(
    txn_id: uuid.UUID,
    body: CorrectIn,
    ctx: OrgContext = require(Permission.REVERSE_TXN),
    db: Session = Depends(get_db),
) -> TxnOut:
    t = get_in_org(db, Transaction, txn_id, ctx, "Transaction")
    return _one(db, svc.correct(db, ctx, t, body.data, body.reason))


@router.get("/{txn_id}/journal")
def transaction_journal(
    txn_id: uuid.UUID, ctx: OrgContext = require(Permission.VIEW), db: Session = Depends(get_db)
) -> list[dict[str, object]]:
    """The accounting entries behind a transaction (shown in Advanced Mode)."""
    t = get_in_org(db, Transaction, txn_id, ctx, "Transaction")
    ids = [i for i in (t.journal_entry_id, t.reversal_entry_id) if i]
    if not ids:
        return []
    entries = db.scalars(
        select(JournalEntry)
        .where(or_(*[JournalEntry.id == i for i in ids]))
        .order_by(JournalEntry.created_at)
    ).all()
    out = []
    for je in entries:
        lines = db.execute(
            select(JournalLine, Account.code, Account.name)
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalLine.entry_id == je.id)
            .order_by(JournalLine.line_no)
        ).all()
        out.append(
            {
                "id": je.id,
                "date": je.entry_date,
                "voucher_type": je.voucher_type,
                "narration": je.narration,
                "is_reversal": je.reversal_of_id is not None,
                "lines": [
                    {
                        "account_code": c,
                        "account_name": n,
                        "debit_paise": ln.debit_paise,
                        "credit_paise": ln.credit_paise,
                    }
                    for ln, c, n in lines
                ],
            }
        )
    return out
