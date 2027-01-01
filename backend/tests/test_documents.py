"""Quotations, work orders and transaction attachments."""

import base64
from collections.abc import Callable
from typing import Any

from tests.conftest import LAKH, Api, K

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
PNG2 = PNG[:-8] + b"\x00\x00\x00\x01" + PNG[-4:]  # different bytes, still sniffs as PNG


def line(desc: str = "Item", rate: int = 100, **kw: Any) -> dict[str, Any]:
    return {"description": desc, "rate_paise": rate, **kw}


def doc(kind: str = "quotation", *lines: dict[str, Any], **kw: Any) -> dict[str, Any]:
    return {"kind": kind, "lines": list(lines) or [line()], **kw}


def _event(api: Api, status: str = "enquiry") -> dict[str, Any]:
    client = api.post("/clients", {"name": "Rahul Sharma", "phone": "98200 11111"})
    return api.post(
        "/events", {"name": "Sharma Wedding", "client_id": client["id"], "status": status}
    )


def _quote(api: Api, **kw: Any) -> dict[str, Any]:
    stage = line("Stage decoration", 100_050, quantity=2, gst_rate_bp=1800)
    sound = line("Sound system", 10 * K, quantity="1.5")
    return api.post("/documents", doc("quotation", stage, sound, **kw))


def test_quotation_totals_are_integer_paise_with_per_line_gst(api: Api) -> None:
    q = _quote(api)
    a, b = q["lines"]
    assert a["amount_paise"] == 200_100 and a["tax_paise"] == 36_018  # 18% of ₹2,001
    assert b["amount_paise"] == 15 * K and b["tax_paise"] == 0
    assert q["subtotal_paise"] == 200_100 + 15 * K
    assert q["tax_paise"] == 36_018
    assert q["total_paise"] == q["subtotal_paise"] + q["tax_paise"]
    assert q["status"] == "draft" and q["number"] == "QT-0001"
    assert q["business"]["name"] == "Test Events"


def test_numbers_run_per_kind_and_idempotency_replays(api: Api) -> None:
    assert _quote(api)["number"] == "QT-0001"
    assert _quote(api)["number"] == "QT-0002"
    assert api.post("/documents", doc("work_order"))["number"] == "WO-0001"
    h = {"Idempotency-Key": "quote-abc"}
    first = api.req("POST", "/documents", 201, headers=h, json=doc())
    again = api.req("POST", "/documents", 200, headers=h, json=doc())
    assert first["id"] == again["id"] and first["number"] == "QT-0003"
    assert len(api.get("/documents?kind=quotation")) == 3


def test_event_link_fills_client_and_other_orgs_are_invisible(
    api: Api, make_api: Callable[..., Api]
) -> None:
    ev = _event(api)
    q = _quote(api, event_id=ev["id"])
    assert q["client_id"] == ev["client_id"] and q["event_name"] == "Sharma Wedding"
    assert q["client"]["phone"] == "98200 11111"
    other = make_api(org_name="Other Co")
    other.get(f"/documents/{q['id']}", expect=404)
    other.patch(f"/documents/{q['id']}", {"title": "hijack"}, expect=404)
    other.post("/documents", doc(event_id=ev["id"]), expect=404)
    assert other.get("/documents") == []


def test_accepting_a_quotation_sets_contract_value_and_confirms_event(api: Api) -> None:
    ev = _event(api)
    q = _quote(api, event_id=ev["id"])
    status = f"/documents/{q['id']}/status"
    api.post(status, {"status": "sent", "apply_to_event": True}, expect=200)
    assert api.get(f"/events/{ev['id']}")["status"] == "quotation_sent"
    done = api.post(status, {"status": "accepted", "apply_to_event": True}, expect=200)
    e = api.get(f"/events/{ev['id']}")
    assert e["status"] == "confirmed" and e["contract_value_paise"] == done["total_paise"]
    # Locked once accepted.
    api.patch(f"/documents/{q['id']}", {"title": "changed"}, expect=409)
    api.req("DELETE", f"/documents/{q['id']}", 409)
    # A copy is editable and gets the next number.
    copy = api.post(f"/documents/{q['id']}/duplicate", {}, expect=201)
    assert copy["status"] == "draft" and copy["number"] == "QT-0002"
    assert copy["total_paise"] == done["total_paise"]
    wo = api.post(f"/documents/{q['id']}/duplicate", {"kind": "work_order"}, expect=201)
    assert wo["number"] == "WO-0001" and wo["kind"] == "work_order"


def test_accountant_cannot_push_quotation_into_event(
    api: Api, make_api: Callable[..., Api]
) -> None:
    ev = _event(api)
    q = _quote(api, event_id=ev["id"])
    acct = make_api(email="ca@example.com", role_in=api, role="accountant")
    status = f"/documents/{q['id']}/status"
    acct.post(status, {"status": "accepted", "apply_to_event": True}, expect=403)
    assert api.get(f"/events/{ev['id']}")["contract_value_paise"] == 0
    acct.post(status, {"status": "sent"}, expect=200)


def test_work_order_lines_come_from_confirmed_event_expenses(api: Api) -> None:
    ev = _event(api, status="confirmed")
    deco = api.category("Decoration")
    common = {"category_id": deco, "event_id": ev["id"], "payment_method": "cash"}
    api.txn(kind="expense", amount_paise=25 * K, description="Stage flowers", **common)
    api.txn(kind="expense", amount_paise=5 * K, description="Entrance arch", **common)
    wrong = api.txn(kind="expense", amount_paise=LAKH, **common)
    api.post(f"/transactions/{wrong['id']}/reverse", {"reason": "typo"}, expect=200)
    api.txn(
        kind="payment_in",
        amount_paise=20 * K,
        client_id=ev["client_id"],
        event_id=ev["id"],
        payment_method="upi",
    )

    by_cat = api.get(f"/events/{ev['id']}/expenditure-lines")
    assert by_cat == [
        {
            "description": "Decoration",
            "category": "Decoration",
            "quantity": 1,
            "rate_paise": 30 * K,
            "gst_rate_bp": 0,
        }
    ]
    items = api.get(f"/events/{ev['id']}/expenditure-lines?group=item")
    assert [i["description"] for i in items] == ["Stage flowers", "Entrance arch"]

    keep = ("description", "category", "quantity", "rate_paise")
    lines = [{k: i[k] for k in keep} for i in items]
    wo = api.post("/documents", doc("work_order", *lines, event_id=ev["id"]))
    # The reversed ₹1L cash expense must not count as money received from the client.
    assert wo["total_paise"] == 30 * K and wo["received_paise"] == 20 * K
    assert wo["valid_until"] is None
    assert api.get(f"/events/{ev['id']}")["financials"]["cash_received_paise"] == 20 * K


def test_documents_never_touch_the_books(api: Api) -> None:
    _quote(api)
    assert api.get("/reports/profit-loss")["total_income_paise"] == 0
    assert api.get("/transactions")["total"] == 0


def test_validation(api: Api) -> None:
    api.post("/documents", {"kind": "quotation", "lines": []}, expect=422)
    api.post("/documents", doc("quotation", line(rate=-1)), expect=422)
    api.post("/documents", doc("quotation", line(quantity=0)), expect=422)
    api.post("/documents", doc("quotation", line(gst_rate_bp=5000)), expect=422)
    dates = {"doc_date": "2026-12-10", "valid_until": "2026-12-01"}
    api.post("/documents", doc("quotation", **dates), expect=422)


def test_client_with_documents_cannot_be_deleted(api: Api) -> None:
    c = api.post("/clients", {"name": "Only quoted"})
    _quote(api, client_id=c["id"])
    api.req("DELETE", f"/clients/{c['id']}", 409)


# ---------------------------------------------------------------- attachments


def _upload(api: Api, txn_id: str, data: bytes = PNG, name: str = "upi.png") -> Any:
    return api.c.post(
        f"/api/v1/transactions/{txn_id}/attachments",
        headers=api.h(),
        files={"file": (name, data, "image/png")},
    )


def _expense(api: Api, amount: int, method: str = "cash") -> dict[str, Any]:
    deco = api.category("Decoration")
    return api.txn(kind="expense", amount_paise=amount, category_id=deco, payment_method=method)


def test_attach_and_detach_screenshot_without_ai(api: Api) -> None:
    t = _expense(api, 10 * K, "upi")
    r = _upload(api, t["id"])
    assert r.status_code == 201, r.text
    att = r.json()
    [listed] = api.get(f"/ai/documents/by-transaction/{t['id']}")
    assert listed["id"] == att["id"] and listed["filename"] == "upi.png"
    assert api.c.get(f"/api/v1/ai/documents/{att['id']}/file", headers=api.h()).content == PNG
    # Same file again on the same entry is fine; on another entry it is refused.
    assert _upload(api, t["id"]).json()["duplicate"] is True
    t2 = _expense(api, K)
    assert _upload(api, t2["id"]).status_code == 409
    assert _upload(api, t2["id"], PNG2, "other.png").status_code == 201
    api.req("DELETE", f"/transactions/{t['id']}/attachments/{att['id']}", 204)
    assert api.get(f"/ai/documents/by-transaction/{t['id']}") == []
    # Attaching never changes the posted entry.
    assert api.get(f"/transactions/{t['id']}")["status"] == "confirmed"


def test_attachments_are_org_scoped_and_checked(api: Api, make_api: Callable[..., Api]) -> None:
    t = _expense(api, K)
    other = make_api(org_name="Other Co")
    assert _upload(other, t["id"]).status_code == 404
    assert _upload(api, t["id"], b"<script>alert(1)</script>", "x.png").status_code == 422
