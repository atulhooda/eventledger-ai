"""Org isolation and role-based access control."""

from collections.abc import Callable

from tests.conftest import Api, K


def test_unauthenticated_rejected(client) -> None:  # type: ignore[no-untyped-def]
    assert client.get("/api/v1/me").status_code == 401
    assert client.get("/api/v1/me", headers={"Authorization": "Bearer nonsense"}).status_code == 401


def test_org_isolation(make_api: Callable[..., Api]) -> None:
    a = make_api(org_name="A Events")
    b = make_api(org_name="B Events")
    ev = a.post("/events", {"name": "Secret Wedding"})
    cat_a = a.category("Venue")
    client_a = a.post("/clients", {"name": "A's client"})

    b.get(f"/events/{ev['id']}", expect=404)
    b.get(f"/clients/{client_a['id']}", expect=404)
    assert all(e["name"] != "Secret Wedding" for e in b.get("/events"))
    # cannot reference another org's records
    b.txn(expect=404, kind="expense", amount_paise=K, category_id=cat_a)
    b.txn(
        expect=404,
        kind="expense",
        amount_paise=K,
        category_id=b.category("Venue"),
        event_id=ev["id"],
    )
    # cannot switch into another org by header
    b.org_id = a.org_id
    b.get("/events", expect=404)


def test_manager_role_limits(make_api: Callable[..., Api]) -> None:
    owner = make_api()
    mgr = make_api(email="mgr@example.com", role_in=owner, role="manager")
    t = mgr.txn(kind="expense", amount_paise=K, category_id=mgr.category("Venue"))
    mgr.post(f"/transactions/{t['id']}/reverse", {"reason": "mistake"}, expect=403)
    mgr.get("/reports/trial-balance", expect=403)
    mgr.patch("/org", {"name": "Hijack"}, expect=403)
    # manager sees only money accounts, not the full chart
    assert all(a["is_money_account"] for a in mgr.get("/accounts"))
    owner.post(f"/transactions/{t['id']}/reverse", {"reason": "mistake"}, expect=200)


def test_accountant_cannot_manage_events(make_api: Callable[..., Api]) -> None:
    owner = make_api()
    acc = make_api(email="ca@example.com", role_in=owner, role="accountant")
    acc.post("/events", {"name": "Nope"}, expect=403)
    assert acc.get("/reports/trial-balance")["balanced"]


def test_last_owner_cannot_be_removed(make_api: Callable[..., Api]) -> None:
    owner = make_api()
    owner.req("DELETE", f"/org/members/{owner.user_id}", 422)
