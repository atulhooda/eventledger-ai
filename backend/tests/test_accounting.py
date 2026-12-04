"""Accounting invariants and the Phase-1 acceptance scenarios (PLAN.md §4)."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.conftest import LAKH, Api, K


def _journal(api: Api, txn_id: str) -> list[dict]:
    return api.get(f"/transactions/{txn_id}/journal")


def _lines_by_account(entry: dict) -> dict[str, tuple[int, int]]:
    return {ln["account_name"]: (ln["debit_paise"], ln["credit_paise"]) for ln in entry["lines"]}


def test_setup_creates_chart_of_accounts_and_categories(api: Api) -> None:
    accts = api.get("/accounts")
    keys = {a["system_key"] for a in accts if a["system_key"]}
    assert {"cash", "bank", "ar", "ap", "client_advances", "vendor_advances"} <= keys
    exp = api.get("/categories?kind=expense")
    assert {"Catering", "Decoration", "Venue", "Miscellaneous"} <= {c["name"] for c in exp}
    tb = api.get("/reports/trial-balance")
    assert tb["balanced"] and tb["rows"] == []


def test_paid_expense_posts_balanced_entry(api: Api) -> None:
    t = api.txn(
        kind="expense",
        amount_paise=10 * K,
        category_id=api.category("Decoration"),
        payment_method="cash",
    )
    assert t["status"] == "confirmed" and t["outstanding_paise"] == 0
    [entry] = _journal(api, t["id"])
    lines = _lines_by_account(entry)
    assert lines["Decoration"] == (10 * K, 0)
    assert lines["Cash in Hand"] == (0, 10 * K)
    assert api.balance("cash") == -10 * K
    assert api.get("/reports/trial-balance")["balanced"]


def test_client_advance_is_not_revenue(api: Api) -> None:
    client = api.post("/clients", {"name": "Rahul Sharma"})
    api.txn(kind="payment_in", amount_paise=3 * LAKH, client_id=client["id"], payment_method="upi")
    pl = api.get("/reports/profit-loss")
    assert pl["total_income_paise"] == 0
    c = api.get(f"/clients/{client['id']}")
    assert c["advance_paise"] == 3 * LAKH and c["receivable_paise"] == 0
    assert api.balance("client_advances") == 3 * LAKH
    assert api.balance("bank") == 3 * LAKH


def test_vendor_advance_is_not_expense(api: Api) -> None:
    v = api.post("/vendors", {"name": "Royal Caterers", "service_category": "caterer"})
    api.txn(kind="payment_out", amount_paise=50 * K, vendor_id=v["id"], payment_method="cash")
    assert api.get("/reports/profit-loss")["total_expenses_paise"] == 0
    assert api.get(f"/vendors/{v['id']}")["advance_paise"] == 50 * K


def test_bill_paid_in_two_parts_creates_no_duplicate_expense(api: Api) -> None:
    v = api.post("/vendors", {"name": "Shree Decorators"})
    bill = api.txn(
        kind="expense",
        amount_paise=50 * K,
        upfront_paid_paise=0,
        category_id=api.category("Decoration"),
        vendor_id=v["id"],
    )
    assert bill["outstanding_paise"] == 50 * K
    for part, left in ((20 * K, 30 * K), (30 * K, 0)):
        api.txn(
            kind="payment_out",
            amount_paise=part,
            vendor_id=v["id"],
            payment_method="upi",
            allocations=[{"target_txn_id": bill["id"], "amount_paise": part}],
        )
        assert api.get(f"/transactions/{bill['id']}")["outstanding_paise"] == left
    assert api.get("/reports/profit-loss")["total_expenses_paise"] == 50 * K
    assert api.balance("ap") == 0
    vend = api.get(f"/vendors/{v['id']}")
    assert vend["payable_paise"] == 0 and vend["advance_paise"] == 0


def test_over_allocation_rejected(api: Api) -> None:
    v = api.post("/vendors", {"name": "V"})
    bill = api.txn(
        kind="expense",
        amount_paise=10 * K,
        upfront_paid_paise=0,
        category_id=api.category("Venue"),
        vendor_id=v["id"],
    )
    r = api.txn(
        expect=422,
        kind="payment_out",
        amount_paise=15 * K,
        vendor_id=v["id"],
        allocations=[{"target_txn_id": bill["id"], "amount_paise": 15 * K}],
    )
    assert "outstanding" in r["error"]["message"]


def test_transfer_is_not_revenue(api: Api) -> None:
    api.txn(kind="opening_balance", amount_paise=1 * LAKH, money_account_id=api.account("cash"))
    api.txn(
        kind="transfer",
        amount_paise=40 * K,
        money_account_id=api.account("cash"),
        to_money_account_id=api.account("bank"),
    )
    pl = api.get("/reports/profit-loss")
    assert pl["total_income_paise"] == 0 and pl["total_expenses_paise"] == 0
    assert api.balance("cash") == 60 * K and api.balance("bank") == 40 * K


def test_reversal_keeps_original_and_balances(api: Api) -> None:
    t = api.txn(
        kind="expense",
        amount_paise=10 * K,
        category_id=api.category("Catering"),
        payment_method="cash",
    )
    r = api.post(f"/transactions/{t['id']}/reverse", {"reason": "entered twice"}, expect=200)
    assert r["status"] == "reversed"
    entries = _journal(api, t["id"])
    assert len(entries) == 2 and entries[1]["is_reversal"]
    assert api.balance("cash") == 0
    assert api.get("/reports/profit-loss")["total_expenses_paise"] == 0
    assert api.get("/reports/trial-balance")["balanced"]
    api.post(f"/transactions/{t['id']}/reverse", {"reason": "again"}, expect=409)


def test_cannot_reverse_bill_with_payments(api: Api) -> None:
    v = api.post("/vendors", {"name": "V"})
    bill = api.txn(
        kind="expense",
        amount_paise=10 * K,
        upfront_paid_paise=0,
        category_id=api.category("Venue"),
        vendor_id=v["id"],
    )
    pay = api.txn(
        kind="payment_out",
        amount_paise=10 * K,
        vendor_id=v["id"],
        allocations=[{"target_txn_id": bill["id"], "amount_paise": 10 * K}],
    )
    api.post(f"/transactions/{bill['id']}/reverse", {"reason": "mistake"}, expect=409)
    api.post(f"/transactions/{pay['id']}/reverse", {"reason": "wrong"}, expect=200)
    assert api.get(f"/transactions/{bill['id']}")["outstanding_paise"] == 10 * K
    api.post(f"/transactions/{bill['id']}/reverse", {"reason": "mistake"}, expect=200)
    assert api.balance("ap") == 0


def test_correction_reverses_and_reposts(api: Api) -> None:
    cat = api.category("Catering")
    t = api.txn(kind="expense", amount_paise=50 * K, category_id=cat, payment_method="cash")
    new = api.post(
        f"/transactions/{t['id']}/correct",
        {
            "reason": "it was 55k",
            "data": {
                "kind": "expense",
                "amount_paise": 55 * K,
                "category_id": cat,
                "payment_method": "cash",
            },
        },
    )
    assert new["corrects_id"] == t["id"] and new["amount_paise"] == 55 * K
    assert api.get(f"/transactions/{t['id']}")["status"] == "reversed"
    assert api.get("/reports/profit-loss")["total_expenses_paise"] == 55 * K


def test_idempotency_key_prevents_duplicates(api: Api) -> None:
    body = {"kind": "expense", "amount_paise": 5 * K, "category_id": api.category("Venue")}
    a = api.post("/transactions", body, headers={"Idempotency-Key": "abc-1"})
    b = api.post("/transactions", body, expect=200, headers={"Idempotency-Key": "abc-1"})
    assert a["id"] == b["id"]
    assert api.get("/transactions")["total"] == 1


def test_duplicate_warning(api: Api) -> None:
    body = {"kind": "expense", "amount_paise": 5 * K, "category_id": api.category("Venue")}
    api.post("/transactions", body)
    second = api.post("/transactions", body)
    assert len(second["possible_duplicates"]) == 1


def test_event_profitability_example(api: Api) -> None:
    """₹10L revenue, ₹7.2L expenses -> ₹2.8L profit, 28% margin; cash shown separately."""
    client = api.post("/clients", {"name": "Sharma family"})
    ev = api.post(
        "/events",
        {
            "name": "Sharma Wedding",
            "client_id": client["id"],
            "contract_value_paise": 10 * LAKH,
            "budget_paise": 8 * LAKH,
        },
    )
    inc = api.txn(
        kind="income",
        amount_paise=10 * LAKH,
        upfront_paid_paise=0,
        category_id=api.category("Event management fees", "income"),
        client_id=client["id"],
        event_id=ev["id"],
    )
    api.txn(
        kind="expense",
        amount_paise=int(7.2 * LAKH),
        category_id=api.category("Catering"),
        event_id=ev["id"],
        payment_method="upi",
    )
    api.txn(
        kind="payment_in",
        amount_paise=3 * LAKH,
        client_id=client["id"],
        event_id=ev["id"],
        payment_method="upi",
        allocations=[{"target_txn_id": inc["id"], "amount_paise": 3 * LAKH}],
    )
    f = api.get(f"/events/{ev['id']}")["financials"]
    assert f["revenue_paise"] == 10 * LAKH
    assert f["expenses_paise"] == int(7.2 * LAKH)
    assert f["profit_paise"] == int(2.8 * LAKH)
    assert f["margin_bp"] == 2800
    assert f["cash_received_paise"] == 3 * LAKH
    assert f["remaining_from_client_paise"] == 7 * LAKH
    assert f["receivable_paise"] == 7 * LAKH
    assert f["cash_paid_paise"] == int(7.2 * LAKH)
    assert f["budget_alert"] == "warning"  # 7.2 of 8 lakh = 90%


def test_event_budget_lines_and_overrun(api: Api) -> None:
    deco = api.category("Decoration")
    ev = api.post(
        "/events",
        {"name": "Patil Wedding", "budgets": [{"category_id": deco, "amount_paise": 1 * LAKH}]},
    )
    assert ev["budget_paise"] == 1 * LAKH
    api.txn(kind="expense", amount_paise=int(1.2 * LAKH), category_id=deco, event_id=ev["id"])
    d = api.get(f"/events/{ev['id']}")
    [line] = d["budgets"]
    assert line["alert"] == "over" and line["used_bp"] == 12000
    assert d["financials"]["budget_alert"] == "over"
    alerts = api.get("/dashboard?period=fy")["budget_alerts"]
    assert alerts and alerts[0]["level"] == "over"


def test_advance_adjustment_settles_receivable(api: Api) -> None:
    c = api.post("/clients", {"name": "Patil"})
    api.txn(kind="payment_in", amount_paise=3 * LAKH, client_id=c["id"])
    inc = api.txn(
        kind="income",
        amount_paise=10 * LAKH,
        upfront_paid_paise=0,
        category_id=api.category("Event management fees", "income"),
        client_id=c["id"],
    )
    api.txn(
        kind="advance_adjust_in",
        amount_paise=3 * LAKH,
        client_id=c["id"],
        allocations=[{"target_txn_id": inc["id"], "amount_paise": 3 * LAKH}],
    )
    cl = api.get(f"/clients/{c['id']}")
    assert cl["advance_paise"] == 0 and cl["receivable_paise"] == 7 * LAKH
    assert api.get(f"/transactions/{inc['id']}")["outstanding_paise"] == 7 * LAKH
    # cannot adjust more advance than exists
    api.txn(
        expect=422,
        kind="advance_adjust_in",
        amount_paise=1 * K,
        client_id=c["id"],
        allocations=[{"target_txn_id": inc["id"], "amount_paise": 1 * K}],
    )


def test_refund_limited_to_advance(api: Api) -> None:
    c = api.post("/clients", {"name": "Joshi"})
    api.txn(kind="payment_in", amount_paise=50 * K, client_id=c["id"])
    api.txn(expect=422, kind="refund_out", amount_paise=60 * K, client_id=c["id"])
    api.txn(kind="refund_out", amount_paise=20 * K, client_id=c["id"])
    assert api.get(f"/clients/{c['id']}")["advance_paise"] == 30 * K
    stmt = api.get(f"/clients/{c['id']}/statement")
    assert stmt["balance_paise"] == -30 * K  # negative = we hold their money


def test_gst_split(api: Api) -> None:
    t = api.txn(
        kind="expense",
        amount_paise=118 * K,
        tax_paise=18 * K,
        category_id=api.category("Equipment rental"),
    )
    lines = _lines_by_account(_journal(api, t["id"])[0])
    assert lines["Equipment rental"] == (100 * K, 0)
    assert lines["GST Input Credit"] == (18 * K, 0)


def test_partial_upfront_payment(api: Api) -> None:
    v = api.post("/vendors", {"name": "Lights Co"})
    t = api.txn(
        kind="expense",
        amount_paise=50 * K,
        upfront_paid_paise=20 * K,
        category_id=api.category("Lighting"),
        vendor_id=v["id"],
        payment_method="upi",
    )
    assert t["outstanding_paise"] == 30 * K
    assert api.get(f"/vendors/{v['id']}")["payable_paise"] == 30 * K
    # unpaid part without a vendor is refused with a plain message
    r = api.txn(
        expect=422,
        kind="expense",
        amount_paise=50 * K,
        upfront_paid_paise=0,
        category_id=api.category("Lighting"),
    )
    assert "vendor" in r["error"]["message"].lower()


def test_drafts_post_nothing_until_confirmed(api: Api) -> None:
    d = api.txn(kind="expense", amount_paise=7 * K, status="draft")
    assert d["status"] == "draft" and d["journal_entry_id"] is None
    r = api.post(f"/transactions/{d['id']}/confirm", expect=422)
    assert "category" in r["error"]["message"].lower()
    api.patch(f"/transactions/{d['id']}", {"category_id": api.category("Marketing")})
    c = api.post(f"/transactions/{d['id']}/confirm", expect=200)
    assert c["status"] == "confirmed"
    api.patch(f"/transactions/{d['id']}", {"amount_paise": 1}, expect=409)


def test_reports_balance_after_mixed_activity(api: Api) -> None:
    c = api.post("/clients", {"name": "Mehta Corp"})
    v = api.post("/vendors", {"name": "Sound Pro"})
    api.txn(kind="opening_balance", amount_paise=2 * LAKH, money_account_id=api.account("bank"))
    inc = api.txn(
        kind="income",
        amount_paise=5 * LAKH,
        upfront_paid_paise=1 * LAKH,
        category_id=api.category("Event management fees", "income"),
        client_id=c["id"],
        payment_method="upi",
    )
    api.txn(
        kind="payment_in",
        amount_paise=2 * LAKH,
        client_id=c["id"],
        allocations=[{"target_txn_id": inc["id"], "amount_paise": 1 * LAKH}],
    )
    bill = api.txn(
        kind="expense",
        amount_paise=80 * K,
        upfront_paid_paise=0,
        category_id=api.category("Sound and DJ"),
        vendor_id=v["id"],
    )
    api.txn(
        kind="payment_out",
        amount_paise=1 * LAKH,
        vendor_id=v["id"],
        allocations=[{"target_txn_id": bill["id"], "amount_paise": 80 * K}],
    )
    bs = api.get("/reports/balance-sheet")
    assert bs["balanced"], bs
    assert api.get("/reports/trial-balance")["balanced"]
    cf = api.get("/reports/cash-flow")
    assert cf["reconciles"], cf
    dash = api.get("/dashboard?period=fy")
    assert dash["totals"]["net_profit_paise"] == 5 * LAKH - 80 * K
    assert dash["totals"]["to_receive_paise"] == 3 * LAKH
    assert dash["totals"]["vendor_advances_paise"] == 20 * K
    assert dash["totals"]["to_pay_paise"] == 0


def test_db_rejects_unbalanced_entry(engine) -> None:  # type: ignore[no-untyped-def]
    with pytest.raises(DBAPIError, match=r"unbalanced|line"), engine.begin() as c:
        org = c.execute(
            text(
                "insert into organizations (id, name) values (gen_random_uuid(), 'x') returning id"
            )
        ).scalar()
        acct = c.execute(
            text(
                "insert into accounts (id, org_id, code, name, type) values "
                "(gen_random_uuid(), :o, '1', 'a', 'asset') returning id"
            ),
            {"o": org},
        ).scalar()
        je = c.execute(
            text(
                "insert into journal_entries (id, org_id, entry_date, "
                "voucher_type, narration) values (gen_random_uuid(), :o, "
                "current_date, 'journal', 'bad') returning id"
            ),
            {"o": org},
        ).scalar()
        c.execute(
            text(
                "insert into journal_lines (id, org_id, entry_id, line_no, account_id, "
                "debit_paise, credit_paise) values (gen_random_uuid(), :o, :e, 0, :a, "
                "100, 0), (gen_random_uuid(), :o, :e, 1, :a, 0, 90)"
            ),
            {"o": org, "e": je, "a": acct},
        )


def test_db_ledger_is_immutable(api: Api, engine) -> None:  # type: ignore[no-untyped-def]
    api.txn(kind="expense", amount_paise=1 * K, category_id=api.category("Venue"))
    with pytest.raises(DBAPIError, match="immutable"), engine.begin() as c:
        c.execute(text("update journal_lines set debit_paise = debit_paise + 1"))
