"""AUTH_MODE=password: one ID/password from the environment, signed session tokens."""

import uuid
from collections.abc import Callable
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

import app.api.auth as auth_api
import app.core.auth as core_auth
import app.core.client_ip as client_ip_mod
from app.core.config import Settings, get_settings
from app.core.ratelimit import SlidingWindow
from app.models import User

SECRET = "x" * 40


@pytest.fixture
def password_mode(monkeypatch: pytest.MonkeyPatch, make_api: Callable[..., Any]) -> Any:
    api = make_api()
    s: Settings = get_settings().model_copy(
        update={
            "auth_mode": "password",
            "login_username": "admin",
            "login_password": "s3cret@321",
            "login_user_id": str(api.user_id),
            "auth_secret": SECRET,
            # As on Railway: the edge's X-Real-IP is the client, unless that is Cloudflare.
            "client_ip_source": "railway",
        }
    )
    monkeypatch.setattr(auth_api, "get_settings", lambda: s)
    monkeypatch.setattr(core_auth, "get_settings", lambda: s)
    monkeypatch.setattr(client_ip_mod, "get_settings", lambda: s)
    monkeypatch.setattr(auth_api, "_failures", SlidingWindow(auth_api.WINDOW_S))
    return api


CF_EDGE = "162.158.4.4"  # inside Cloudflare's 162.158.0.0/15


def _login(
    client: TestClient,
    user: str,
    pw: str,
    ip: str = "203.0.113.7",
    headers: dict[str, str] | None = None,
) -> Any:
    return client.post(
        "/api/v1/auth/login",
        json={"username": user, "password": pw},
        headers={"X-Real-IP": ip, **(headers or {})},
    )


def test_login_issues_token_that_opens_the_app(client: TestClient, password_mode: Any) -> None:
    r = _login(client, "Admin ", "s3cret@321")
    assert r.status_code == 200, r.text
    token = r.json()["access_token"]
    me = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["id"] == str(password_mode.user_id)


def test_wrong_password_and_wrong_id_are_refused(client: TestClient, password_mode: Any) -> None:
    assert _login(client, "admin", "nope").status_code == 401
    assert _login(client, "root", "s3cret@321").status_code == 401
    assert "access_token" not in _login(client, "admin", "nope").json()


def test_dev_tokens_and_forged_sessions_are_refused(client: TestClient, password_mode: Any) -> None:
    uid = str(password_mode.user_id)
    for token in (
        f"dev:{uid}",
        jwt.encode(
            {"sub": uid, "iss": "engageo", "aud": "engageo-app", "exp": 9999999999},
            "wrong-secret-" * 4,
            algorithm="HS256",
        ),
        jwt.encode(
            {"sub": uid, "iss": "engageo", "aud": "engageo-app", "exp": 1},
            SECRET,
            algorithm="HS256",
        ),
    ):
        r = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
        assert r.status_code == 401, token


def test_repeated_failures_are_throttled(client: TestClient, password_mode: Any) -> None:
    for _ in range(auth_api.MAX_FAILURES):
        assert _login(client, "admin", "guess", ip="198.51.100.1").status_code == 401
    # Locked even with the right password, but only for that client.
    assert _login(client, "admin", "s3cret@321", ip="198.51.100.1").status_code == 429
    assert _login(client, "admin", "s3cret@321", ip="198.51.100.2").status_code == 200


def test_forged_forwarded_for_does_not_dodge_the_lockout(
    client: TestClient, password_mode: Any
) -> None:
    for i in range(auth_api.MAX_FAILURES):
        fwd = {"X-Forwarded-For": f"10.0.{i}.1, 198.51.100.1"}
        assert _login(client, "admin", "guess", ip="198.51.100.1", headers=fwd).status_code == 401
    fresh = {"X-Forwarded-For": "10.99.99.99"}
    assert _login(client, "admin", "guess", ip="198.51.100.1", headers=fresh).status_code == 429
    assert _login(client, "admin", "s3cret@321", ip="198.51.100.1").status_code == 429


def test_lockout_behind_cloudflare_keys_on_cf_connecting_ip(
    client: TestClient, password_mode: Any
) -> None:
    visitor = {"CF-Connecting-IP": "203.0.113.80"}
    for i in range(auth_api.MAX_FAILURES):
        h = {**visitor, "X-Forwarded-For": f"10.1.{i}.1, 203.0.113.80"}
        assert _login(client, "admin", "guess", ip=CF_EDGE, headers=h).status_code == 401
    h = {**visitor, "X-Forwarded-For": "10.2.0.1"}
    assert _login(client, "admin", "guess", ip=CF_EDGE, headers=h).status_code == 429
    # Another visitor on the same Cloudflare edge address is not locked out.
    other = {"CF-Connecting-IP": "203.0.113.81"}
    assert _login(client, "admin", "s3cret@321", ip=CF_EDGE, headers=other).status_code == 200


def test_forged_cf_connecting_ip_does_not_dodge_the_lockout(
    client: TestClient, password_mode: Any
) -> None:
    # Straight at the *.up.railway.app address: the header is the caller's own invention.
    for i in range(auth_api.MAX_FAILURES):
        h = {"CF-Connecting-IP": f"203.0.113.{i + 1}"}
        assert _login(client, "admin", "guess", ip="198.51.100.9", headers=h).status_code == 401
    h = {"CF-Connecting-IP": "203.0.113.200"}
    assert _login(client, "admin", "guess", ip="198.51.100.9", headers=h).status_code == 429


def test_lockout_cannot_be_aimed_at_someone_else(client: TestClient, password_mode: Any) -> None:
    # Before: the first X-Forwarded-For entry was the key, so anyone could lock out a victim.
    for _ in range(auth_api.MAX_FAILURES + 2):
        _login(client, "admin", "guess", ip="198.51.100.66", headers={"X-Forwarded-For": "V"})
    assert _login(client, "admin", "s3cret@321", ip="203.0.113.5").status_code == 200


def test_correct_login_clears_only_its_own_key(client: TestClient, password_mode: Any) -> None:
    for _ in range(auth_api.MAX_FAILURES - 1):
        assert _login(client, "admin", "guess", ip="198.51.100.1").status_code == 401
        assert _login(client, "admin", "guess", ip="198.51.100.2").status_code == 401
    assert _login(client, "admin", "s3cret@321", ip="198.51.100.1").status_code == 200
    # 198.51.100.1 starts again from zero; 198.51.100.2 still has its nine failures.
    assert _login(client, "admin", "guess", ip="198.51.100.1").status_code == 401
    assert _login(client, "admin", "guess", ip="198.51.100.2").status_code == 401
    assert _login(client, "admin", "guess", ip="198.51.100.2").status_code == 429
    assert _login(client, "admin", "guess", ip="198.51.100.1").status_code == 401


def test_lockout_map_stays_bounded(
    client: TestClient, password_mode: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [5000.0]
    window = SlidingWindow(auth_api.WINDOW_S, sweep_at=20, clock=lambda: clock[0])
    monkeypatch.setattr(auth_api, "_failures", window)
    for i in range(50):
        _login(client, "admin", "guess", ip=f"198.18.0.{i}")
    assert len(auth_api._failures) == 50
    clock[0] += auth_api.WINDOW_S + 1
    for i in range(5):
        _login(client, "admin", "guess", ip=f"198.19.0.{i}")
    assert len(auth_api._failures) == 5
    # The old failures are gone: the first client is not locked.
    assert _login(client, "admin", "s3cret@321", ip="198.18.0.0").status_code == 200


def test_login_is_off_in_other_modes(client: TestClient) -> None:
    assert _login(client, "admin", "whatever").status_code == 404


def test_password_mode_settings_are_validated() -> None:
    base: dict[str, Any] = {
        "_env_file": None,
        "auth_mode": "password",
        "login_username": "admin",
        "login_password": "pw",
    }
    with pytest.raises(ValueError, match="LOGIN_USER_ID"):
        Settings(**base, login_user_id="", auth_secret=SECRET)
    with pytest.raises(ValueError, match="at least 32"):
        Settings(**base, login_user_id=str(uuid.uuid4()), auth_secret="short")


@pytest.fixture
def fresh_login(monkeypatch: pytest.MonkeyPatch, password_mode: Any) -> uuid.UUID:
    """Password mode whose LOGIN_USER_ID has no row yet, as on a fresh production database."""
    fresh = uuid.uuid4()
    s = auth_api.get_settings().model_copy(update={"login_user_id": str(fresh)})
    monkeypatch.setattr(auth_api, "get_settings", lambda: s)
    monkeypatch.setattr(core_auth, "get_settings", lambda: s)
    return fresh


def test_first_login_creates_the_account(
    client: TestClient, engine: Engine, fresh_login: uuid.UUID
) -> None:
    with Session(engine) as db:
        assert db.get(User, fresh_login) is None
    r = _login(client, "admin", "s3cret@321")
    assert r.status_code == 200, r.text
    me = client.get("/api/v1/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"})
    assert me.status_code == 200, me.text
    assert me.json()["id"] == str(fresh_login)
    assert me.json()["memberships"] == []  # the business is created on the setup page
    with Session(engine) as db:
        user = db.get(User, fresh_login)
        assert user is not None
        assert (
            user.email == f"{fresh_login}@users.invalid"
        )  # LOGIN_USERNAME "admin" is not an email


def test_a_wrong_password_creates_nothing(
    client: TestClient, engine: Engine, fresh_login: uuid.UUID
) -> None:
    assert _login(client, "admin", "nope").status_code == 401
    assert _login(client, "root", "s3cret@321").status_code == 401
    with Session(engine) as db:
        assert db.get(User, fresh_login) is None


def test_the_next_login_reuses_the_account(
    client: TestClient, engine: Engine, fresh_login: uuid.UUID
) -> None:
    assert _login(client, "admin", "s3cret@321").status_code == 200
    assert _login(client, "admin", "s3cret@321").status_code == 200
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(User).where(User.id == fresh_login)) == 1


def test_an_email_login_name_becomes_the_account_email(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, engine: Engine, fresh_login: uuid.UUID
) -> None:
    s = auth_api.get_settings().model_copy(update={"login_username": "Owner@Example.com"})
    monkeypatch.setattr(auth_api, "get_settings", lambda: s)
    monkeypatch.setattr(core_auth, "get_settings", lambda: s)
    assert _login(client, "owner@example.com", "s3cret@321").status_code == 200
    with Session(engine) as db:
        user = db.get(User, fresh_login)
        assert user is not None and user.email == "owner@example.com"
