"""Chart of accounts, categories, clients and vendors."""

import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.db import get_db
from app.core.errors import Conflict, ValidationFailed
from app.models import (
    Account,
    Client,
    Event,
    JournalEntry,
    JournalLine,
    TransactionCategory,
    Vendor,
)
from app.models.accounting import DEBIT_NORMAL
from app.schemas.core import (
    AccountOut,
    AccountPatch,
    CategoryIn,
    CategoryOut,
    CategoryPatch,
    ClientIn,
    ClientOut,
    ClientPatch,
    EventOut,
    MoneyAccountIn,
    Statement,
    VendorIn,
    VendorOut,
    VendorPatch,
)
from app.services import events as event_svc
from app.services import parties, reports, setup
from app.services.common import audit, get_in_org, snapshot
from app.services.ledger import balance_signed

router = APIRouter()


# ------------------------------------------------------------------ accounts


@router.get("/accounts", response_model=list[AccountOut])
def list_accounts(
    ctx: Ctx, money_only: bool = False, db: Session = Depends(get_db, scope="function")
) -> list[AccountOut]:
    if not money_only and not ctx.can(Permission.VIEW_ACCOUNTING):
        money_only = True
    q = select(Account).where(Account.org_id == ctx.org_id)
    if money_only:
        q = q.where(Account.is_money_account.is_(True))
    accts = db.scalars(q.order_by(Account.code)).all()
    sums = {r["account_id"]: r["balance_paise"] for r in reports._account_sums(db, ctx.org_id)}
    out = []
    for a in accts:
        o = AccountOut.model_validate(a)
        o.balance_paise = sums.get(a.id, 0)
        out.append(o)
    return out


@router.post("/accounts/money", response_model=AccountOut, status_code=201)
def add_money_account(
    body: MoneyAccountIn,
    ctx: OrgContext = require(Permission.MANAGE_ACCOUNTS),
    db: Session = Depends(get_db, scope="function"),
) -> Account:
    codes = db.scalars(
        select(Account.code).where(Account.org_id == ctx.org_id, Account.is_money_account.is_(True))
    ).all()
    used = {int(c) for c in codes if c.isdigit()}
    code = next(str(c) for c in range(1011, 1099) if c not in used)
    a = Account(
        org_id=ctx.org_id,
        code=code,
        name=body.name,
        type="asset",
        subtype=body.subtype,
        is_money_account=True,
        bank_name=body.bank_name,
        account_number_last4=body.account_number_last4,
        ifsc=body.ifsc,
    )
    db.add(a)
    db.flush()
    audit(db, ctx, "create", a)
    return a


@router.patch("/accounts/{account_id}", response_model=AccountOut)
def patch_account(
    account_id: uuid.UUID,
    body: AccountPatch,
    ctx: OrgContext = require(Permission.MANAGE_ACCOUNTS),
    db: Session = Depends(get_db, scope="function"),
) -> Account:
    a = get_in_org(db, Account, account_id, ctx, "Account")
    if a.system_key and body.is_active is False:
        raise ValidationFailed("System accounts cannot be archived")
    before = snapshot(a)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(a, k, v)
    db.flush()
    audit(db, ctx, "update", a, before)
    return a


@router.get("/accounts/{account_id}/ledger")
def account_ledger(
    account_id: uuid.UUID,
    date_from: date | None = None,
    date_to: date | None = None,
    ctx: OrgContext = require(Permission.VIEW_ACCOUNTING),
    db: Session = Depends(get_db, scope="function"),
) -> dict[str, object]:
    """Transaction history (general ledger) for one account, with running balance."""
    a = get_in_org(db, Account, account_id, ctx, "Account")
    sign = 1 if a.type in DEBIT_NORMAL else -1
    opening = 0
    if date_from:
        opening = sign * balance_signed(
            db, ctx.org_id, account_id=a.id, as_of=date_from - timedelta(days=1)
        )
    q = (
        select(JournalLine, JournalEntry)
        .join(JournalEntry, JournalEntry.id == JournalLine.entry_id)
        .where(JournalLine.account_id == a.id)
    )
    if date_from:
        q = q.where(JournalEntry.entry_date >= date_from)
    if date_to:
        q = q.where(JournalEntry.entry_date <= date_to)
    q = q.order_by(JournalEntry.entry_date, JournalEntry.created_at, JournalLine.line_no)
    bal = opening
    rows = []
    for ln, je in db.execute(q).all():
        bal += sign * (ln.debit_paise - ln.credit_paise)
        rows.append(
            {
                "entry_id": je.id,
                "date": je.entry_date,
                "narration": je.narration,
                "voucher_type": je.voucher_type,
                "source_txn_id": je.source_txn_id,
                "debit_paise": ln.debit_paise,
                "credit_paise": ln.credit_paise,
                "balance_paise": bal,
                "is_reversal": je.reversal_of_id is not None,
            }
        )
    return {
        "account": AccountOut.model_validate(a).model_dump(),
        "opening_paise": opening,
        "closing_paise": bal,
        "rows": rows,
    }


# ------------------------------------------------------------------ categories


@router.get("/categories", response_model=list[CategoryOut])
def list_categories(
    ctx: Ctx,
    kind: str | None = None,
    include_inactive: bool = False,
    db: Session = Depends(get_db, scope="function"),
) -> list[TransactionCategory]:
    q = select(TransactionCategory).where(TransactionCategory.org_id == ctx.org_id)
    if kind:
        q = q.where(TransactionCategory.kind == kind)
    if not include_inactive:
        q = q.where(TransactionCategory.is_active.is_(True))
    return list(
        db.scalars(
            q.order_by(
                TransactionCategory.kind,
                TransactionCategory.is_default.desc(),
                TransactionCategory.name,
            )
        ).all()
    )


@router.post("/categories", response_model=CategoryOut, status_code=201)
def add_category(
    body: CategoryIn,
    ctx: OrgContext = require(Permission.WRITE_TXN),
    db: Session = Depends(get_db, scope="function"),
) -> TransactionCategory:
    cat = setup.add_category(db, ctx.org_id, body.name, body.kind, body.icon)
    audit(db, ctx, "create", cat)
    return cat


@router.patch("/categories/{category_id}", response_model=CategoryOut)
def patch_category(
    category_id: uuid.UUID,
    body: CategoryPatch,
    ctx: OrgContext = require(Permission.MANAGE_ACCOUNTS),
    db: Session = Depends(get_db, scope="function"),
) -> TransactionCategory:
    cat = get_in_org(db, TransactionCategory, category_id, ctx, "Category")
    before = snapshot(cat)
    if body.name:
        dup = db.scalar(
            select(TransactionCategory).where(
                TransactionCategory.org_id == ctx.org_id,
                TransactionCategory.kind == cat.kind,
                TransactionCategory.name.ilike(body.name),
                TransactionCategory.id != cat.id,
            )
        )
        if dup:
            raise Conflict("A category with that name exists")
        cat.name = body.name
        acct = db.get(Account, cat.account_id)
        if acct:
            acct.name = body.name
    if body.is_active is not None:
        cat.is_active = body.is_active
    db.flush()
    audit(db, ctx, "update", cat, before)
    return cat


# ------------------------------------------------------------------ clients


@router.get("/clients", response_model=list[ClientOut])
def list_clients(
    ctx: Ctx,
    q: str | None = None,
    include_inactive: bool = False,
    db: Session = Depends(get_db, scope="function"),
) -> list[ClientOut]:
    stmt = select(Client).where(Client.org_id == ctx.org_id, parties.search_filter(Client, q))
    if not include_inactive:
        stmt = stmt.where(Client.is_active.is_(True))
    return parties.clients_out(db, ctx, list(db.scalars(stmt.order_by(Client.name)).all()))


@router.post("/clients", response_model=ClientOut, status_code=201)
def create_client(
    body: ClientIn,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> ClientOut:
    c = parties.create_client(db, ctx, body)
    return parties.clients_out(db, ctx, [c])[0]


@router.get("/clients/{client_id}", response_model=ClientOut)
def get_client(
    client_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> ClientOut:
    return parties.clients_out(db, ctx, [get_in_org(db, Client, client_id, ctx, "Client")])[0]


@router.patch("/clients/{client_id}", response_model=ClientOut)
def patch_client(
    client_id: uuid.UUID,
    body: ClientPatch,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> ClientOut:
    c = get_in_org(db, Client, client_id, ctx, "Client")
    before = snapshot(c)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(c, k, v)
    db.flush()
    audit(db, ctx, "update", c, before)
    return parties.clients_out(db, ctx, [c])[0]


@router.delete("/clients/{client_id}", status_code=204)
def delete_client(
    client_id: uuid.UUID,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> None:
    parties.delete_party(db, ctx, get_in_org(db, Client, client_id, ctx, "Client"))


@router.get("/clients/{client_id}/statement", response_model=Statement)
def client_statement(
    client_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> Statement:
    return parties.statement(db, ctx, get_in_org(db, Client, client_id, ctx, "Client"))


@router.get("/clients/{client_id}/events", response_model=list[EventOut])
def client_events(
    client_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> list[EventOut]:
    get_in_org(db, Client, client_id, ctx, "Client")
    evs = db.scalars(
        select(Event)
        .where(Event.org_id == ctx.org_id, Event.client_id == client_id)
        .order_by(Event.start_date.desc().nulls_last())
    ).all()
    return event_svc.to_out(db, ctx, list(evs))


# ------------------------------------------------------------------ vendors


@router.get("/vendors", response_model=list[VendorOut])
def list_vendors(
    ctx: Ctx,
    q: str | None = None,
    service_category: str | None = None,
    include_inactive: bool = False,
    db: Session = Depends(get_db, scope="function"),
) -> list[VendorOut]:
    stmt = select(Vendor).where(Vendor.org_id == ctx.org_id, parties.search_filter(Vendor, q))
    if service_category:
        stmt = stmt.where(Vendor.service_category == service_category)
    if not include_inactive:
        stmt = stmt.where(Vendor.is_active.is_(True))
    return parties.vendors_out(db, ctx, list(db.scalars(stmt.order_by(Vendor.name)).all()))


@router.post("/vendors", response_model=VendorOut, status_code=201)
def create_vendor(
    body: VendorIn,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> VendorOut:
    v = parties.create_vendor(db, ctx, body)
    return parties.vendors_out(db, ctx, [v])[0]


@router.get("/vendors/{vendor_id}", response_model=VendorOut)
def get_vendor(
    vendor_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> VendorOut:
    return parties.vendors_out(db, ctx, [get_in_org(db, Vendor, vendor_id, ctx, "Vendor")])[0]


@router.patch("/vendors/{vendor_id}", response_model=VendorOut)
def patch_vendor(
    vendor_id: uuid.UUID,
    body: VendorPatch,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> VendorOut:
    v = get_in_org(db, Vendor, vendor_id, ctx, "Vendor")
    before = snapshot(v)
    for k, val in body.model_dump(exclude_unset=True).items():
        setattr(v, k, val)
    db.flush()
    audit(db, ctx, "update", v, before)
    return parties.vendors_out(db, ctx, [v])[0]


@router.delete("/vendors/{vendor_id}", status_code=204)
def delete_vendor(
    vendor_id: uuid.UUID,
    ctx: OrgContext = require(Permission.MANAGE_PARTIES),
    db: Session = Depends(get_db, scope="function"),
) -> None:
    parties.delete_party(db, ctx, get_in_org(db, Vendor, vendor_id, ctx, "Vendor"))


@router.get("/vendors/{vendor_id}/statement", response_model=Statement)
def vendor_statement(
    vendor_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> Statement:
    return parties.statement(db, ctx, get_in_org(db, Vendor, vendor_id, ctx, "Vendor"))
