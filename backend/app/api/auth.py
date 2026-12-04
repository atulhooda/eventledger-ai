"""ID/password sign-in for AUTH_MODE=password (one shared login from the environment)."""

import hmac
import threading
import time
import uuid
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.auth import issue_session_token
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import NotFound, RateLimited, Unauthorized
from app.models import User

router = APIRouter()

MAX_FAILURES = 10
WINDOW_S = 15 * 60
_failures: dict[str, deque[float]] = defaultdict(deque)
_lock = threading.Lock()


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=200)


class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: str


def _client_key(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() or (request.client.host if request.client else "unknown")


def _recent_failures(key: str, now: float) -> deque[float]:
    q = _failures[key]
    while q and now - q[0] > WINDOW_S:
        q.popleft()
    return q


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


@router.post("/auth/login", response_model=LoginOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> LoginOut:
    s = get_settings()
    if s.auth_mode != "password":
        raise NotFound("Password sign-in is not enabled")
    key = _client_key(request)
    now = time.monotonic()
    with _lock:
        if len(_recent_failures(key, now)) >= MAX_FAILURES:
            raise RateLimited("Too many wrong attempts. Try again in 15 minutes.")
    # Compare both fields every time so timing doesn't reveal which one was wrong.
    ok_user = _same(body.username.strip().lower(), s.login_username.strip().lower())
    ok_pass = _same(body.password, s.login_password)
    if not (ok_user and ok_pass):
        with _lock:
            _recent_failures(key, now).append(now)
        raise Unauthorized("Wrong ID or password")
    user_id = uuid.UUID(s.login_user_id)
    if not db.get(User, user_id):
        raise Unauthorized("The sign-in account is not set up on this server")
    with _lock:
        _failures.pop(key, None)
    token, expires = issue_session_token(user_id)
    return LoginOut(access_token=token, expires_at=expires.isoformat())
