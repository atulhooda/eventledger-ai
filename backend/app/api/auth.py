"""ID/password sign-in for AUTH_MODE=password (one shared login from the environment)."""

import hmac
import logging
import uuid

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.auth import issue_session_token
from app.core.client_ip import client_ip
from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import NotFound, RateLimited, Unauthorized
from app.core.ratelimit import SlidingWindow
from app.models import User

router = APIRouter()
log = logging.getLogger("engageo")

MAX_FAILURES = 10
WINDOW_S = 15 * 60
# Wrong logins per client IP (app.core.client_ip). Keys whose failures have all expired are
# dropped, so the map holds only clients with a recent wrong attempt.
_failures = SlidingWindow(WINDOW_S)


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=200)


class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: str


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


@router.post("/auth/login", response_model=LoginOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> LoginOut:
    s = get_settings()
    if s.auth_mode != "password":
        raise NotFound("Password sign-in is not enabled")
    key = client_ip(request)
    if _failures.count(key) >= MAX_FAILURES:
        log.debug("password login locked for client %s", key)
        raise RateLimited("Too many wrong attempts. Try again in 15 minutes.")
    # Compare both fields every time so timing doesn't reveal which one was wrong.
    ok_user = _same(body.username.strip().lower(), s.login_username.strip().lower())
    ok_pass = _same(body.password, s.login_password)
    if not (ok_user and ok_pass):
        _failures.add(key)
        raise Unauthorized("Wrong ID or password")
    user_id = uuid.UUID(s.login_user_id)
    if not db.get(User, user_id):
        raise Unauthorized("The sign-in account is not set up on this server")
    _failures.reset(key)
    token, expires = issue_session_token(user_id)
    return LoginOut(access_token=token, expires_at=expires.isoformat())
