"""Business setup: organization, owner membership, default chart of accounts and categories."""

import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.errors import Conflict, ValidationFailed
from app.models import (
    Account,
    Organization,
    OrganizationMembership,
    TransactionCategory,
    User,
)
from app.services.common import audit

# (code, name, type, subtype, system_key, is_money)
SYSTEM_ACCOUNTS: list[tuple[str, str, str, str | None, str | None, bool]] = [
    ("1001", "Cash in Hand", "asset", "cash", "cash", True),
    ("1002", "Petty Cash", "asset", "cash", "petty_cash", True),
    ("1010", "Bank Account", "asset", "bank", "bank", True),
    ("1100", "Money to Receive (Accounts Receivable)", "asset", "receivable", "ar", False),
    ("1200", "Advances Paid to Vendors", "asset", "vendor_advance", "vendor_advances", False),
    ("1300", "GST Input Credit", "asset", "tax", "gst_input", False),
    ("2001", "Money to Pay (Accounts Payable)", "liability", "payable", "ap", False),
    (
        "2100",
        "Advances Received from Clients",
        "liability",
        "client_advance",
        "client_advances",
        False,
    ),
    ("2200", "GST Payable (Output)", "liability", "tax", "gst_output", False),
    ("3001", "Owner's Capital", "equity", "equity", "capital", False),
    ("3002", "Opening Balance Equity", "equity", "equity", "opening_equity", False),
    ("3100", "Retained Earnings", "equity", "equity", "retained_earnings", False),
]

DEFAULT_EXPENSE_CATEGORIES: list[tuple[str, str]] = [
    ("Catering", "utensils"),
    ("Decoration", "flower"),
    ("Venue", "building"),
    ("Photography", "camera"),
    ("Videography", "video"),
    ("Lighting", "lightbulb"),
    ("Sound and DJ", "music"),
    ("Entertainment", "sparkles"),
    ("Transportation", "truck"),
    ("Accommodation", "bed"),
    ("Marketing", "megaphone"),
    ("Staff and labour", "users"),
    ("Equipment rental", "wrench"),
    ("Office expenses", "briefcase"),
    ("Miscellaneous", "circle"),
]

DEFAULT_INCOME_CATEGORIES: list[tuple[str, str]] = [
    ("Event management fees", "party-popper"),
    ("Decoration services", "flower"),
    ("Catering services", "utensils"),
    ("Commission", "percent"),
    ("Other income", "circle"),
]

CODE_RANGE = {"expense": (5001, 5999), "income": (4001, 4999)}


def _next_code(db: Session, org_id: uuid.UUID, kind: str) -> str:
    lo, hi = CODE_RANGE[kind]
    codes = db.scalars(
        select(Account.code).where(Account.org_id == org_id, Account.type == kind)
    ).all()
    used = {int(c) for c in codes if c.isdigit()}
    for c in range(lo, hi + 1):
        if c not in used:
            return str(c)
    raise ValidationFailed("No free account codes left for this category type")


def add_category(
    db: Session,
    org_id: uuid.UUID,
    name: str,
    kind: str,
    icon: str | None = None,
    is_default: bool = False,
) -> TransactionCategory:
    name = name.strip()
    if not name:
        raise ValidationFailed("Category name is required")
    exists = db.scalar(
        select(func.count())
        .select_from(TransactionCategory)
        .where(
            TransactionCategory.org_id == org_id,
            TransactionCategory.kind == kind,
            func.lower(TransactionCategory.name) == name.lower(),
        )
    )
    if exists:
        raise Conflict(f"Category '{name}' already exists")
    acct = Account(org_id=org_id, code=_next_code(db, org_id, kind), name=name, type=kind)
    db.add(acct)
    db.flush()
    cat = TransactionCategory(
        org_id=org_id, name=name, kind=kind, account_id=acct.id, icon=icon, is_default=is_default
    )
    db.add(cat)
    db.flush()
    return cat


def create_organization(
    db: Session, owner: User, name: str, *, is_demo: bool = False, **fields: object
) -> Organization:
    org = Organization(name=name.strip(), is_demo=is_demo, **fields)
    db.add(org)
    db.flush()
    db.add(OrganizationMembership(org_id=org.id, user_id=owner.id, role="owner"))
    for code, aname, atype, subtype, key, money in SYSTEM_ACCOUNTS:
        db.add(
            Account(
                org_id=org.id,
                code=code,
                name=aname,
                type=atype,
                subtype=subtype,
                system_key=key,
                is_money_account=money,
            )
        )
    db.flush()
    for cname, icon in DEFAULT_EXPENSE_CATEGORIES:
        add_category(db, org.id, cname, "expense", icon, is_default=True)
    for cname, icon in DEFAULT_INCOME_CATEGORIES:
        add_category(db, org.id, cname, "income", icon, is_default=True)
    audit(db, OrgContext(org.id, owner.id, "owner"), "create", org)
    return org
