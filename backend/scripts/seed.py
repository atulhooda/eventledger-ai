"""Seed a DEMO business with fictional Indian event-management data.

    uv run python -m scripts.seed           # create if missing
    uv run python -m scripts.seed --reset   # wipe and recreate the demo org only

Demo data lives in its own organization flagged `is_demo=true` and is never mixed with a
real business. Refuses to run when ENVIRONMENT=production. All names are fictional.
"""

import argparse
import sys
import uuid
from datetime import date, timedelta

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.config import get_settings
from app.core.dates import today_ist
from app.core.db import session_factory
from app.models import Account, Client, Organization, TransactionCategory, User, Vendor
from app.schemas.core import BudgetLineIn, EventIn, TaskIn
from app.schemas.transactions import AllocationIn, TxnIn
from app.services import events as event_svc
from app.services import setup
from app.services import transactions as txn_svc

DEMO_OWNER = uuid.UUID("00000000-0000-4000-8000-000000000001")
DEMO_MANAGER = uuid.UUID("00000000-0000-4000-8000-000000000002")
DEMO_ACCOUNTANT = uuid.UUID("00000000-0000-4000-8000-000000000003")
L = 100_000 * 100  # ₹1 lakh in paise
K = 1_000 * 100  # ₹1,000 in paise

ORG_TABLES = [  # delete order for --reset
    "payment_allocations",
    "audit_logs",
    "event_tasks",
    "event_budgets",
    "transactions",
    "journal_lines",
    "journal_entries",
    "events",
    "transaction_categories",
    "accounts",
    "clients",
    "vendors",
    "organization_memberships",
]


def reset_demo(db: Session) -> None:
    ids = db.scalars(select(Organization.id).where(Organization.is_demo.is_(True))).all()
    if not ids:
        return
    # Ledger rows are immutable by trigger; bypass triggers ONLY for this demo wipe.
    db.execute(text("SET LOCAL session_replication_role = replica"))
    for t in ORG_TABLES:
        db.execute(text(f"DELETE FROM {t} WHERE org_id = ANY(:ids)"), {"ids": list(ids)})
    db.execute(text("DELETE FROM organizations WHERE id = ANY(:ids)"), {"ids": list(ids)})
    db.execute(text("SET LOCAL session_replication_role = origin"))
    db.flush()


def ensure_user(db: Session, uid: uuid.UUID, email: str, name: str) -> User:
    u = db.get(User, uid)
    if not u:
        u = User(id=uid, email=email, full_name=name)
        db.add(u)
        db.flush()
    return u


def seed(db: Session) -> Organization:
    owner = ensure_user(db, DEMO_OWNER, "owner@demo.engageo.example", "Aarav Kulkarni")
    ensure_user(db, DEMO_MANAGER, "manager@demo.engageo.example", "Priya Nair")
    ensure_user(db, DEMO_ACCOUNTANT, "accounts@demo.engageo.example", "CA Vikram Rao")
    org = setup.create_organization(
        db,
        owner,
        "Visionary Events (Demo)",
        is_demo=True,
        legal_name="Visionary Events",
        city="Pune",
        state="Maharashtra",
        phone="8530722768",
        email="info@visionaryevents.in",
        address=(
            "Bramhacorp Business Park, Office No-402, 4th Floor, "
            "Wadgaon Sheri, Pune, Maharashtra 411014"
        ),
        default_language="en",
    )
    from app.models import OrganizationMembership

    db.add(OrganizationMembership(org_id=org.id, user_id=DEMO_MANAGER, role="manager"))
    db.add(OrganizationMembership(org_id=org.id, user_id=DEMO_ACCOUNTANT, role="accountant"))
    ctx = OrgContext(org.id, owner.id, "owner")

    cats = {
        c.name: c.id
        for c in db.scalars(
            select(TransactionCategory).where(TransactionCategory.org_id == org.id)
        ).all()
    }
    acct = {
        a.system_key: a.id
        for a in db.scalars(select(Account).where(Account.org_id == org.id)).all()
        if a.system_key
    }
    hdfc = Account(
        org_id=org.id,
        code="1011",
        name="HDFC Current A/c",
        type="asset",
        subtype="bank",
        is_money_account=True,
        bank_name="HDFC Bank",
        account_number_last4="4821",
    )
    db.add(hdfc)
    db.flush()

    today = today_ist()

    def d(days: int) -> date:
        return today + timedelta(days=days)

    def txn(**kw: object) -> uuid.UUID:
        t, _ = txn_svc.create(db, ctx, TxnIn(**kw), source="seed")  # type: ignore[arg-type]
        return t.id

    # ---- clients
    def client(name: str, **kw: object) -> uuid.UUID:
        c = Client(org_id=org.id, name=name, **kw)
        db.add(c)
        db.flush()
        return c.id

    sharma = client(
        "Rahul Sharma", phone="98765 43210", city="Pune", aliases=["Sharma ji"], source="Referral"
    )
    patil = client(
        "Sneha Patil",
        phone="99230 11223",
        city="Pune",
        aliases=["Patil family"],
        source="Instagram",
    )
    mehta = client(
        "Mehta Industries Pvt Ltd",
        company="Mehta Industries",
        phone="020 2567 8900",
        gstin="27AABCM1234F1Z5",
        city="Pune",
        source="Website",
    )
    technova = client(
        "TechNova Solutions",
        company="TechNova Solutions LLP",
        phone="80 4567 1234",
        city="Bengaluru",
        source="LinkedIn",
    )
    ananya = client("Ananya Iyer", phone="98450 77889", city="Pune")
    kapoor = client("Kapoor Family", phone="98111 22334", city="Mumbai", aliases=["Kapoor ji"])
    joshi = client("Amit Joshi", phone="97654 32109", city="Nashik", source="Walk-in")
    deshmukh = client("Deshmukh Family", phone="94220 55667", city="Pune")

    # ---- vendors
    def vendor(name: str, cat: str, **kw: object) -> uuid.UUID:
        v = Vendor(org_id=org.id, name=name, service_category=cat, **kw)
        db.add(v)
        db.flush()
        return v.id

    caterer = vendor(
        "Shree Ganesh Caterers",
        "caterer",
        phone="98900 12345",
        agreed_rates="Veg thali ₹650/plate, Non-veg ₹850/plate",
        rating=5,
        upi_id="shreeganesh@okhdfc",
        aliases=["Ganesh caterers", "catering wale"],
    )
    decor = vendor(
        "Royal Decorators",
        "decorator",
        phone="98901 23456",
        rating=4,
        aliases=["Royal decor", "decoration wale"],
        gstin="27AAFFR5678K1Z2",
    )
    photo = vendor(
        "Pixel Perfect Studios",
        "photographer",
        phone="98902 34567",
        rating=5,
        agreed_rates="Wedding package ₹1.2L (2 days, candid + traditional)",
    )
    dj = vendor("Sur Sangam DJ & Sound", "dj_sound", phone="98903 45678", rating=4)
    lights = vendor(
        "Bright Lights Co",
        "lighting",
        phone="98904 56789",
        rating=3,
        performance_notes="Late setup at Mehta event — confirm timings in writing",
    )
    transport = vendor(
        "Om Sai Travels",
        "transport",
        phone="98905 67890",
        agreed_rates="Innova ₹18/km, Tempo Traveller ₹26/km",
    )
    venue = vendor("Hotel Grand Residency", "venue", phone="020 2611 0000", gstin="27AAACH9876L1Z9")
    labour = vendor(
        "Ramesh Labour Contractor", "labour", phone="98906 78901", agreed_rates="₹900/person/day"
    )
    tent = vendor("Rent-a-Tent Equipment", "equipment", phone="98907 89012")

    # ---- opening balances (start of FY)
    fy0 = date(today.year if today.month >= 4 else today.year - 1, 4, 1)
    txn(kind="opening_balance", amount_paise=150 * K, money_account_id=acct["cash"], txn_date=fy0)
    txn(kind="opening_balance", amount_paise=12 * L, money_account_id=acct["bank"], txn_date=fy0)
    txn(kind="opening_balance", amount_paise=4 * L, money_account_id=hdfc.id, txn_date=fy0)

    inc_cat = cats["Event management fees"]

    def event(**kw: object) -> uuid.UUID:
        return event_svc.create(db, ctx, EventIn(**kw)).id  # type: ignore[arg-type]

    # ---- 1. Completed wedding: Sharma Wedding
    ev_sharma = event(
        name="Sharma Wedding",
        aliases=["Sharma ki shaadi", "Rahul wedding"],
        event_type="wedding",
        status="completed",
        client_id=sharma,
        start_date=d(-30),
        end_date=d(-29),
        venue="Hotel Grand Residency, Pune",
        city="Pune",
        guest_count=450,
        contract_value_paise=12 * L,
        budgets=[
            BudgetLineIn(category_id=cats[c], amount_paise=a)
            for c, a in [
                ("Catering", 3 * L),
                ("Decoration", int(1.8 * L)),
                ("Venue", 2 * L),
                ("Photography", int(1.2 * L)),
                ("Sound and DJ", 40 * K),
                ("Lighting", 35 * K),
                ("Transportation", 25 * K),
            ]
        ],
    )
    txn(
        kind="payment_in",
        amount_paise=3 * L,
        client_id=sharma,
        event_id=ev_sharma,
        payment_method="bank_transfer",
        reference="NEFT-SHARMA-ADV",
        txn_date=d(-95),
        description="Booking advance",
    )
    inv_sharma = txn(
        kind="income",
        amount_paise=12 * L,
        upfront_paid_paise=0,
        category_id=inc_cat,
        client_id=sharma,
        event_id=ev_sharma,
        txn_date=d(-29),
        due_date=d(-15),
        description="Wedding management — final bill",
    )
    txn(
        kind="advance_adjust_in",
        amount_paise=3 * L,
        client_id=sharma,
        txn_date=d(-29),
        allocations=[AllocationIn(target_txn_id=inv_sharma, amount_paise=3 * L)],
    )
    txn(
        kind="payment_in",
        amount_paise=6 * L,
        client_id=sharma,
        event_id=ev_sharma,
        payment_method="upi",
        txn_date=d(-20),
        reference="UPI 4521",
        allocations=[AllocationIn(target_txn_id=inv_sharma, amount_paise=6 * L)],
    )
    for cat, v, amt, paid, ago in [
        ("Catering", caterer, int(3.1 * L), int(3.1 * L), -29),
        ("Decoration", decor, int(1.75 * L), 1 * L, -30),
        ("Venue", venue, 2 * L, 2 * L, -31),
        ("Photography", photo, int(1.2 * L), 80 * K, -29),
        ("Sound and DJ", dj, 38 * K, 38 * K, -29),
        ("Lighting", lights, 42 * K, 42 * K, -30),
        ("Transportation", transport, 24 * K, 24 * K, -29),
        ("Staff and labour", labour, 18 * K, 18 * K, -29),
    ]:
        txn(
            kind="expense",
            amount_paise=amt,
            upfront_paid_paise=paid,
            category_id=cats[cat],
            vendor_id=v,
            event_id=ev_sharma,
            payment_method="upi",
            txn_date=d(ago),
            due_date=d(-10) if paid < amt else None,
        )

    # ---- 2. Upcoming wedding: Patil Wedding
    ev_patil = event(
        name="Patil Wedding",
        aliases=["Patil lagna", "Sneha wedding"],
        event_type="wedding",
        status="upcoming",
        client_id=patil,
        start_date=d(16),
        end_date=d(17),
        venue="Shubh Mangal Lawns, Baner",
        city="Pune",
        guest_count=600,
        contract_value_paise=15 * L,
        budgets=[
            BudgetLineIn(category_id=cats[c], amount_paise=a)
            for c, a in [
                ("Catering", 4 * L),
                ("Decoration", int(2.5 * L)),
                ("Venue", int(1.5 * L)),
                ("Photography", int(1.5 * L)),
                ("Sound and DJ", 50 * K),
                ("Lighting", 60 * K),
                ("Transportation", 40 * K),
                ("Staff and labour", 50 * K),
            ]
        ],
    )
    txn(
        kind="payment_in",
        amount_paise=5 * L,
        client_id=patil,
        event_id=ev_patil,
        payment_method="cheque",
        reference="CHQ 004512",
        txn_date=d(-40),
        description="Booking advance",
    )
    txn(
        kind="payment_out",
        amount_paise=1 * L,
        vendor_id=caterer,
        event_id=ev_patil,
        payment_method="upi",
        txn_date=d(-21),
        description="Catering booking advance",
    )
    txn(
        kind="payment_out",
        amount_paise=75 * K,
        vendor_id=venue,
        event_id=ev_patil,
        payment_method="bank_transfer",
        txn_date=d(-35),
        description="Lawn booking advance",
    )
    txn(
        kind="expense",
        amount_paise=int(1.5 * L),
        upfront_paid_paise=0,
        category_id=cats["Venue"],
        vendor_id=venue,
        event_id=ev_patil,
        txn_date=d(-5),
        due_date=d(10),
        description="Lawn rent",
    )
    txn(
        kind="expense",
        amount_paise=95 * K,
        upfront_paid_paise=50 * K,
        category_id=cats["Decoration"],
        vendor_id=decor,
        event_id=ev_patil,
        payment_method="upi",
        txn_date=d(-3),
        due_date=d(12),
        description="Mandap + stage florals",
    )
    for title, due, done in [
        ("Finalise menu tasting with Shree Ganesh", -7, True),
        ("Confirm mandap design with Royal Decorators", -2, True),
        ("Book Tempo Travellers for baraat", 3, False),
        ("Share guest list with hotel for room block", 5, False),
        ("Collect second instalment from client", 7, False),
        ("Final walkthrough at venue", 14, False),
    ]:
        task = event_svc.add_task(
            db,
            ctx,
            db.get(event_svc.Event, ev_patil),  # type: ignore[arg-type]
            TaskIn(title=title, due_date=d(due)),
        )
        task.is_done = done

    # ---- 3. Completed corporate: Mehta annual meet (GST)
    ev_mehta = event(
        name="Mehta Industries Annual Meet",
        event_type="corporate",
        status="completed",
        client_id=mehta,
        start_date=d(-55),
        venue="The Westin, Koregaon Park",
        city="Pune",
        guest_count=220,
        contract_value_paise=int(7.08 * L),
        budget_paise=int(4.5 * L),
    )
    inv_mehta = txn(
        kind="income",
        amount_paise=int(7.08 * L),
        tax_paise=int(1.08 * L),
        upfront_paid_paise=0,
        category_id=inc_cat,
        client_id=mehta,
        event_id=ev_mehta,
        txn_date=d(-54),
        due_date=d(-24),
        invoice_number="UEC/25-26/014",
        description="Annual meet — invoice",
    )
    txn(
        kind="payment_in",
        amount_paise=int(7.08 * L),
        client_id=mehta,
        event_id=ev_mehta,
        payment_method="bank_transfer",
        txn_date=d(-30),
        reference="RTGS MEHTA",
        allocations=[AllocationIn(target_txn_id=inv_mehta, amount_paise=int(7.08 * L))],
    )
    for cat, v, amt in [
        ("Venue", venue, int(1.6 * L)),
        ("Catering", caterer, int(1.32 * L)),
        ("Lighting", lights, 38 * K),
        ("Sound and DJ", dj, 30 * K),
        ("Equipment rental", tent, 25 * K),
        ("Marketing", None, 12 * K),
    ]:
        txn(
            kind="expense",
            amount_paise=amt,
            category_id=cats[cat],
            vendor_id=v,
            event_id=ev_mehta,
            payment_method="bank_transfer",
            txn_date=d(-55),
        )

    # ---- 4. Ongoing corporate launch near budget: TechNova
    ev_tech = event(
        name="TechNova Product Launch",
        event_type="corporate",
        status="ongoing",
        client_id=technova,
        start_date=d(-1),
        end_date=d(1),
        venue="JW Marriott, Senapati Bapat Rd",
        city="Pune",
        guest_count=300,
        contract_value_paise=8 * L,
        budgets=[
            BudgetLineIn(category_id=cats[c], amount_paise=a)
            for c, a in [
                ("Venue", int(2.2 * L)),
                ("Decoration", 1 * L),
                ("Lighting", 80 * K),
                ("Sound and DJ", 60 * K),
                ("Catering", int(1.4 * L)),
            ]
        ],
    )
    txn(
        kind="payment_in",
        amount_paise=4 * L,
        client_id=technova,
        event_id=ev_tech,
        payment_method="bank_transfer",
        txn_date=d(-25),
        description="50% advance",
    )
    for cat, v, amt, paid in [
        ("Venue", venue, int(2.2 * L), int(2.2 * L)),
        ("Decoration", decor, int(1.35 * L), 1 * L),
        ("Lighting", lights, 78 * K, 78 * K),
        ("Sound and DJ", dj, 55 * K, 55 * K),
        ("Catering", caterer, 72 * K, 0),
    ]:
        txn(
            kind="expense",
            amount_paise=amt,
            upfront_paid_paise=paid,
            category_id=cats[cat],
            vendor_id=v,
            event_id=ev_tech,
            payment_method="upi",
            txn_date=d(-2),
            due_date=d(6) if paid < amt else None,
        )

    inv_tech = txn(
        kind="income",
        amount_paise=8 * L,
        upfront_paid_paise=0,
        category_id=inc_cat,
        client_id=technova,
        event_id=ev_tech,
        txn_date=d(-1),
        due_date=d(14),
        invoice_number="UEC/26-27/031",
        description="Product launch — invoice",
    )
    txn(
        kind="advance_adjust_in",
        amount_paise=4 * L,
        client_id=technova,
        txn_date=d(-1),
        allocations=[AllocationIn(target_txn_id=inv_tech, amount_paise=4 * L)],
    )

    # ---- earlier completed events this season
    for name, etype, cid_name, ago, contract, costs in [
        (
            "Gokhale Wedding",
            "wedding",
            "Neha Gokhale",
            -180,
            9 * L,
            [
                ("Catering", caterer, int(2.6 * L)),
                ("Decoration", decor, int(1.4 * L)),
                ("Venue", venue, int(1.3 * L)),
                ("Photography", photo, 95 * K),
                ("Sound and DJ", dj, 35 * K),
            ],
        ),
        (
            "Rotary Club Annual Gala",
            "corporate",
            "Rotary Club of Pune West",
            -140,
            int(3.5 * L),
            [
                ("Venue", venue, 90 * K),
                ("Catering", caterer, 98 * K),
                ("Entertainment", None, 40 * K),
                ("Lighting", lights, 22 * K),
            ],
        ),
    ]:
        cid = client(cid_name, city="Pune")
        eid = event(
            name=name,
            event_type=etype,
            status="completed",
            client_id=cid,
            start_date=d(ago),
            city="Pune",
            contract_value_paise=contract,
            budget_paise=sum(c[2] for c in costs),
        )
        txn(
            kind="income",
            amount_paise=contract,
            category_id=inc_cat,
            client_id=cid,
            event_id=eid,
            payment_method="bank_transfer",
            txn_date=d(ago),
        )
        for cat, v, amt in costs:
            txn(
                kind="expense",
                amount_paise=amt,
                category_id=cats[cat],
                vendor_id=v,
                event_id=eid,
                payment_method="upi",
                txn_date=d(ago),
            )

    # ---- Event ready for closing: Hyatt Regency (the accountant's closing example).
    # Billed ₹5L; vendors ₹3.1L (₹1L still unpaid); client paid ₹3L (₹2L pending).
    hyatt = client("Hyatt Regency Pune", company="Hyatt Regency", city="Pune")
    ev_hyatt = event(
        name="Hyatt Regency Annual Gala",
        event_type="corporate",
        status="ongoing",
        client_id=hyatt,
        start_date=d(-4),
        end_date=d(-3),
        venue="Hyatt Regency, Nagar Road, Pune",
        city="Pune",
        guest_count=300,
        contract_value_paise=5 * L,
        budget_paise=int(3.6 * L),
    )
    hyatt_bill = txn(
        kind="income",
        amount_paise=5 * L,
        upfront_paid_paise=0,
        category_id=inc_cat,
        client_id=hyatt,
        event_id=ev_hyatt,
        txn_date=d(-3),
        invoice_number="VE/26-27/044",
        description="Annual Gala: event management",
    )
    for cat, v, amt, paid in [
        ("Catering", caterer, int(1.6 * L), True),
        ("Decoration", decor, 75 * K, False),
        ("Sound and DJ", dj, 35 * K, True),
        ("Lighting", lights, 25 * K, False),
        ("Miscellaneous", None, 15 * K, True),
    ]:
        txn(
            kind="expense",
            amount_paise=amt,
            category_id=cats[cat],
            vendor_id=v,
            event_id=ev_hyatt,
            txn_date=d(-3),
            **({"payment_method": "upi"} if paid else {"upfront_paid_paise": 0}),
        )
    txn(
        kind="payment_in",
        amount_paise=3 * L,
        client_id=hyatt,
        event_id=ev_hyatt,
        payment_method="bank_transfer",
        reference="UTR HDFC 0412",
        txn_date=d(-2),
        allocations=[AllocationIn(target_txn_id=hyatt_bill, amount_paise=3 * L)],
    )

    # ---- 5. Completed birthday
    ev_bday = event(
        name="Ananya's 30th Birthday",
        event_type="birthday",
        status="completed",
        client_id=ananya,
        start_date=d(-110),
        venue="Terrace Garden, Kalyani Nagar",
        city="Pune",
        guest_count=80,
        contract_value_paise=int(1.8 * L),
        budget_paise=int(1.2 * L),
    )
    txn(
        kind="income",
        amount_paise=int(1.8 * L),
        category_id=inc_cat,
        client_id=ananya,
        event_id=ev_bday,
        payment_method="upi",
        txn_date=d(-110),
    )
    for cat, amt in [("Decoration", 45 * K), ("Catering", 52 * K), ("Sound and DJ", 15 * K)]:
        txn(
            kind="expense",
            amount_paise=amt,
            category_id=cats[cat],
            event_id=ev_bday,
            payment_method="cash",
            txn_date=d(-110),
        )

    # ---- 6. Planning: Kapoor sangeet
    ev_kapoor = event(
        name="Kapoor Sangeet Night",
        event_type="wedding",
        status="planning",
        client_id=kapoor,
        start_date=d(45),
        venue="Blue Sea Banquets, Worli",
        city="Mumbai",
        guest_count=250,
        contract_value_paise=4 * L,
        budget_paise=int(2.8 * L),
    )
    txn(
        kind="payment_in",
        amount_paise=1 * L,
        client_id=kapoor,
        event_id=ev_kapoor,
        payment_method="upi",
        txn_date=d(-6),
        description="Token advance",
    )

    # ---- 7/8. Pipeline enquiries
    event(
        name="Joshi Wedding",
        event_type="wedding",
        status="enquiry",
        client_id=joshi,
        start_date=d(80),
        city="Nashik",
        guest_count=700,
        contract_value_paise=18 * L,
        notes="Wants destination feel; budget flexible. Follow up after Diwali.",
    )
    event(
        name="Deshmukh Engagement",
        event_type="private",
        status="quotation_sent",
        client_id=deshmukh,
        start_date=d(30),
        city="Pune",
        guest_count=120,
        contract_value_paise=int(2.5 * L),
    )

    # ---- business overheads (no event)
    for m in range(1, 8):
        day = date(fy0.year, fy0.month, 5) + timedelta(days=30 * (m - 1))
        if day > today:
            break
        txn(
            kind="expense",
            amount_paise=25 * K,
            category_id=cats["Office expenses"],
            payment_method="bank_transfer",
            txn_date=day,
            description="Office rent",
        )
        txn(
            kind="expense",
            amount_paise=60 * K,
            category_id=cats["Staff and labour"],
            payment_method="bank_transfer",
            txn_date=day + timedelta(days=25),
            description="Staff salaries",
        )
    txn(
        kind="expense",
        amount_paise=18 * K,
        category_id=cats["Marketing"],
        payment_method="card",
        txn_date=d(-12),
        description="Instagram ads — wedding season",
    )
    txn(
        kind="transfer",
        amount_paise=50 * K,
        money_account_id=acct["bank"],
        to_money_account_id=acct["petty_cash"],
        txn_date=d(-15),
        description="Petty cash top-up",
    )
    txn(
        kind="expense",
        amount_paise=3 * K + 450 * 100,
        category_id=cats["Miscellaneous"],
        money_account_id=acct["petty_cash"],
        payment_method="cash",
        txn_date=d(-1),
        description="Tea, snacks for site team",
    )
    # a draft left for the owner to finish
    txn(
        kind="expense",
        amount_paise=12 * K,
        status="draft",
        vendor_id=transport,
        event_id=ev_patil,
        description="Guest pickup — confirm category",
    )
    return org


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset", action="store_true", help="delete and recreate the demo org")
    args = ap.parse_args()
    if get_settings().environment == "production":
        sys.exit("Refusing to seed demo data in production.")
    db = session_factory()()
    try:
        exists = db.scalar(select(Organization.id).where(Organization.is_demo.is_(True)))
        if exists and not args.reset:
            print("Demo org already exists (use --reset to recreate).")
            return
        if args.reset:
            reset_demo(db)
        org = seed(db)
        db.commit()
        print(f"Seeded demo org {org.id} — log in as demo owner {DEMO_OWNER}")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
