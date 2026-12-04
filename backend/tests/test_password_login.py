"""AUTH_MODE=password: one ID/password from the environment, signed session tokens."""

import uuid
from collections.abc import Callable
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient

import app.api.auth as auth_api
import app.core.auth as core_auth
from app.core.config import Settings, get_settings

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
        }
    )
    monkeypatch.setattr(auth_api, "get_settings", lambda: s)
    monkeypatch.setattr(core_auth, "get_settings", lambda: s)
    auth_api._failures.clear()
    return api


def _login(client: TestClient, user: str, pw: str, ip: str = "203.0.113.7") -> Any:
    return client.post(
        "/api/v1/auth/login",
        json={"username": user, "password": pw},
        headers={"X-Forwarded-For": ip},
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
