"""Authentication (Supabase JWT, or a clearly-labelled dev mock) and org/role context."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from functools import lru_cache
from typing import Annotated, Any

import jwt
from fastapi import Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import Forbidden, NotFound, Unauthorized
from app.models import OrganizationMembership, User


class Permission(StrEnum):
    VIEW = "view"
    WRITE_TXN = "write_txn"
    REVERSE_TXN = "reverse_txn"
    MANAGE_PARTIES = "manage_parties"
    MANAGE_EVENTS = "manage_events"
    VIEW_ACCOUNTING = "view_accounting"  # P&L, balance sheet, trial balance, journals
    MANAGE_ACCOUNTS = "manage_accounts"  # chart of accounts, bank accounts, categories
    MANAGE_ORG = "manage_org"  # business settings and members


ROLE_PERMISSIONS: dict[str, frozenset[Permission]] = {
    "owner": frozenset(Permission),
    "accountant": frozenset(
        {
            Permission.VIEW,
            Permission.WRITE_TXN,
            Permission.REVERSE_TXN,
            Permission.MANAGE_PARTIES,
            Permission.VIEW_ACCOUNTING,
            Permission.MANAGE_ACCOUNTS,
        }
    ),
    "manager": frozenset(
        {
            Permission.VIEW,
            Permission.WRITE_TXN,
            Permission.MANAGE_PARTIES,
            Permission.MANAGE_EVENTS,
        }
    ),
}


@dataclass(frozen=True)
class OrgContext:
    org_id: uuid.UUID
    user_id: uuid.UUID
    role: str

    def can(self, perm: Permission) -> bool:
        return perm in ROLE_PERMISSIONS.get(self.role, frozenset())


@lru_cache
def _jwks_client(url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(url, cache_keys=True)


def _verify_supabase_token(token: str) -> dict[str, Any]:
    s = get_settings()
    try:
        if s.supabase_jwt_secret:
            return jwt.decode(
                token, s.supabase_jwt_secret, algorithms=["HS256"], audience="authenticated"
            )
        if not s.supabase_url:
            raise Unauthorized("Server auth is not configured")
        jwks = _jwks_client(f"{s.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json")
        key = jwks.get_signing_key_from_jwt(token)
        return jwt.decode(token, key.key, algorithms=["ES256", "RS256"], audience="authenticated")
    except jwt.PyJWTError as e:
        raise Unauthorized("Invalid or expired session") from e


SESSION_ISSUER = "engageo"
SESSION_AUDIENCE = "engageo-app"


def issue_session_token(user_id: uuid.UUID) -> tuple[str, datetime]:
    """Signed session for AUTH_MODE=password."""
    s = get_settings()
    expires = datetime.now(UTC) + timedelta(hours=s.auth_session_hours)
    claims = {
        "sub": str(user_id),
        "iss": SESSION_ISSUER,
        "aud": SESSION_AUDIENCE,
        "iat": datetime.now(UTC),
        "exp": expires,
    }
    return jwt.encode(claims, s.auth_secret, algorithm="HS256"), expires


def _password_session_user(db: Session, token: str) -> User:
    s = get_settings()
    try:
        claims = jwt.decode(
            token,
            s.auth_secret,
            algorithms=["HS256"],
            audience=SESSION_AUDIENCE,
            issuer=SESSION_ISSUER,
            options={"require": ["sub", "exp"]},
        )
        uid = uuid.UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError) as e:
        raise Unauthorized("Invalid or expired session") from e
    user = db.get(User, uid)
    if not user:
        raise Unauthorized("Invalid or expired session")
    return user


def get_current_user(
    authorization: Annotated[str | None, Header()] = None,
    db: Session = Depends(get_db, scope="function"),
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise Unauthorized("Missing bearer token")
    token = authorization[7:].strip()
    s = get_settings()

    if s.auth_mode == "dev":
        # DEVELOPMENT MOCK ONLY: "dev:<user uuid>" for a user that already exists in the DB.
        # Config validation refuses this mode when ENVIRONMENT=production.
        if not token.startswith("dev:"):
            raise Unauthorized("Dev auth mode expects 'dev:<user-id>' tokens")
        try:
            uid = uuid.UUID(token[4:])
        except ValueError as e:
            raise Unauthorized("Bad dev token") from e
        user = db.get(User, uid)
        if not user:
            raise Unauthorized("Unknown dev user")
        return user

    if s.auth_mode == "password":
        return _password_session_user(db, token)

    claims = _verify_supabase_token(token)
    uid = uuid.UUID(claims["sub"])
    user = db.get(User, uid)
    if not user:
        meta = claims.get("user_metadata") or {}
        user = User(
            id=uid,
            email=claims.get("email") or f"{uid}@users.invalid",
            full_name=meta.get("full_name") or meta.get("name"),
        )
        db.add(user)
        db.flush()
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def get_org_context(
    user: CurrentUser,
    x_org_id: Annotated[str | None, Header()] = None,
    db: Session = Depends(get_db, scope="function"),
) -> OrgContext:
    if not x_org_id:
        raise Forbidden("Select a business first (missing X-Org-Id)")
    try:
        org_id = uuid.UUID(x_org_id)
    except ValueError as e:
        raise NotFound("Business not found") from e
    m = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.org_id == org_id, OrganizationMembership.user_id == user.id
        )
    )
    if not m:
        # 404, not 403: do not reveal that another org exists.
        raise NotFound("Business not found")
    return OrgContext(org_id=org_id, user_id=user.id, role=m.role)


Ctx = Annotated[OrgContext, Depends(get_org_context)]


def require(perm: Permission) -> Any:
    def dep(ctx: Ctx) -> OrgContext:
        if not ctx.can(perm):
            raise Forbidden(f"Your role ({ctx.role}) cannot do this")
        return ctx

    return Depends(dep)
