"""Event closing statement. Read-only: it changes nothing in the books.

Client billing, vendor expenses, payments received and pending, and the final profit for one
event, with the open items that stop the event from being closed."""

import uuid
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.models import Client, Event, Transaction
from app.schemas.closing import (
    ClosingBill,
    ClosingCategory,
    ClosingCheck,
    ClosingPayment,
    ClosingVendor,
    EventClosing,
)
from app.services import events as event_svc
from app.services import transactions as txn_svc

OTHER_SPENDS = "Other spends"


def statement(db: Session, ctx: OrgContext, ev: Event) -> EventClosing:
    fin = event_svc.financials(db, ctx.org_id, [ev])[ev.id]
    rows = list(
        db.scalars(
            select(Transaction)
            .where(
                Transaction.org_id == ctx.org_id,
                Transaction.event_id == ev.id,
                Transaction.status == "confirmed",
                Transaction.kind.in_(("income", "expense", "payment_in", "refund_out")),
            )
            .order_by(Transaction.txn_date, Transaction.created_at)
        )
    )
    txns = txn_svc.to_out(db, rows)
    drafts = (
        db.scalar(
            select(func.count())
            .select_from(Transaction)
            .where(
                Transaction.org_id == ctx.org_id,
                Transaction.event_id == ev.id,
                Transaction.status == "draft",
            )
        )
        or 0
    )

    bills: list[ClosingBill] = []
    payments: list[ClosingPayment] = []
    vendors: dict[uuid.UUID | None, dict] = {}
    cats: dict[str, int] = defaultdict(int)
    for t in txns:
        if t.kind == "income":
            bills.append(
                ClosingBill(
                    txn_id=t.id,
                    date=t.txn_date,
                    description=t.description or t.category_name or "Client bill",
                    amount_paise=t.amount_paise,
                    settled_paise=t.settled_paise or 0,
                    pending_paise=t.outstanding_paise or 0,
                )
            )
        elif t.kind in ("payment_in", "refund_out"):
            payments.append(
                ClosingPayment(
                    txn_id=t.id,
                    date=t.txn_date,
                    kind=t.kind,
                    amount_paise=t.amount_paise if t.kind == "payment_in" else -t.amount_paise,
                    method=t.payment_method,
                    reference=t.reference,
                )
            )
        else:  # expense
            v = vendors.setdefault(
                t.vendor_id,
                {"name": t.vendor_name or OTHER_SPENDS, "cats": [], "billed": 0, "paid": 0},
            )
            v["billed"] += t.amount_paise
            v["paid"] += t.settled_paise or 0
            cat = t.category_name or "Other"
            if cat not in v["cats"]:
                v["cats"].append(cat)
            cats[cat] += t.amount_paise

    vendor_rows = sorted(
        (
            ClosingVendor(
                vendor_id=vid,
                name=v["name"],
                categories=v["cats"],
                billed_paise=v["billed"],
                paid_paise=v["paid"],
                pending_paise=v["billed"] - v["paid"],
            )
            for vid, v in vendors.items()
        ),
        key=lambda r: (r.vendor_id is None, -r.billed_paise),
    )

    billed = fin.revenue_paise
    from_contract = billed == 0 and ev.contract_value_paise > 0
    client_billing = ev.contract_value_paise if from_contract else billed
    received = fin.cash_received_paise
    pending_client = max(0, client_billing - received)
    vendor_pending = sum(r.pending_paise for r in vendor_rows)
    profit = client_billing - fin.expenses_paise
    checks = [
        ClosingCheck(
            key="billed", ok=billed > 0, amount_paise=client_billing if from_contract else 0
        ),
        ClosingCheck(key="drafts", ok=drafts == 0, count=drafts),
        ClosingCheck(key="client_paid", ok=pending_client == 0, amount_paise=pending_client),
        ClosingCheck(key="vendors_paid", ok=vendor_pending == 0, amount_paise=vendor_pending),
    ]
    client = db.get(Client, ev.client_id) if ev.client_id else None
    return EventClosing(
        event_id=ev.id,
        event_name=ev.name,
        status=ev.status,
        client_name=client.name if client else None,
        start_date=ev.start_date,
        end_date=ev.end_date,
        venue=ev.venue,
        contract_value_paise=ev.contract_value_paise,
        billed_paise=billed,
        client_billing_paise=client_billing,
        billing_from_contract=from_contract,
        vendor_expenses_paise=fin.expenses_paise,
        received_paise=received,
        pending_from_client_paise=pending_client,
        vendor_paid_paise=fin.cash_paid_paise,
        vendor_pending_paise=vendor_pending,
        profit_paise=profit,
        margin_bp=(profit * 10000 // client_billing) if client_billing > 0 else None,
        cash_position_paise=received - fin.cash_paid_paise,
        client_bills=bills,
        client_payments=payments,
        vendors=vendor_rows,
        categories=[
            ClosingCategory(name=k, amount_paise=v)
            for k, v in sorted(cats.items(), key=lambda kv: -kv[1])
        ],
        checks=checks,
        ready_to_close=all(c.ok for c in checks),
    )
