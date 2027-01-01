from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import Ctx, CurrentUser, OrgContext, Permission, require
from app.core.db import get_db
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.models import AuditLog, Organization, OrganizationMembership, User
from app.schemas.core import (
    LogoIn,
    LogoOut,
    MemberIn,
    MemberOut,
    MembershipOut,
    MeOut,
    MePatch,
    OrgIn,
    OrgOut,
    OrgPatch,
)
from app.services import setup
from app.services.common import audit, snapshot

router = APIRouter()


def _me(db: Session, user: User) -> MeOut:
    rows = db.execute(
        select(Organization, OrganizationMembership.role)
        .join(OrganizationMembership, OrganizationMembership.org_id == Organization.id)
        .where(OrganizationMembership.user_id == user.id)
        .order_by(Organization.is_demo, Organization.created_at)
    ).all()
    return MeOut(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        preferred_language=user.preferred_language,
        memberships=[MembershipOut(org=OrgOut.model_validate(o), role=r) for o, r in rows],
    )


@router.get("/me", response_model=MeOut)
def get_me(user: CurrentUser, db: Session = Depends(get_db, scope="function")) -> MeOut:
    return _me(db, user)


@router.patch("/me", response_model=MeOut)
def patch_me(
    body: MePatch, user: CurrentUser, db: Session = Depends(get_db, scope="function")
) -> MeOut:
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(user, k, v)
    db.flush()
    return _me(db, user)


@router.post("/orgs", response_model=OrgOut, status_code=201)
def create_org(
    body: OrgIn, user: CurrentUser, db: Session = Depends(get_db, scope="function")
) -> Organization:
    """Business setup: creates the org, makes the caller its owner, seeds accounts/categories."""
    return setup.create_organization(db, user, **body.model_dump())


@router.get("/org", response_model=OrgOut)
def get_org(ctx: Ctx, db: Session = Depends(get_db, scope="function")) -> Organization:
    org = db.get(Organization, ctx.org_id)
    assert org is not None
    return org


@router.patch("/org", response_model=OrgOut)
def patch_org(
    body: OrgPatch,
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> Organization:
    org = db.get(Organization, ctx.org_id)
    assert org is not None
    before = snapshot(org)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(org, k, v)
    db.flush()
    audit(db, ctx, "update", org, before)
    return org


@router.get("/org/logo", response_model=LogoOut)
def get_logo(ctx: Ctx, db: Session = Depends(get_db, scope="function")) -> LogoOut:
    return LogoOut(
        data_url=db.scalar(select(Organization.logo_data_url).where(Organization.id == ctx.org_id))
    )


@router.put("/org/logo", response_model=LogoOut)
def put_logo(
    body: LogoIn,
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> LogoOut:
    org = db.get(Organization, ctx.org_id)
    assert org is not None
    before = snapshot(org)
    org.logo_data_url = body.data_url
    db.flush()
    audit(db, ctx, "update", org, before)
    return LogoOut(data_url=org.logo_data_url)


@router.delete("/org/logo", status_code=204)
def delete_logo(
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> Response:
    org = db.get(Organization, ctx.org_id)
    assert org is not None
    if org.logo_data_url is not None:
        before = snapshot(org)
        org.logo_data_url = None
        db.flush()
        audit(db, ctx, "update", org, before)
    return Response(status_code=204)


@router.get("/org/members", response_model=list[MemberOut])
def list_members(ctx: Ctx, db: Session = Depends(get_db, scope="function")) -> list[MemberOut]:
    rows = db.execute(
        select(User, OrganizationMembership.role)
        .join(OrganizationMembership, OrganizationMembership.user_id == User.id)
        .where(OrganizationMembership.org_id == ctx.org_id)
    ).all()
    return [MemberOut(user_id=u.id, email=u.email, full_name=u.full_name, role=r) for u, r in rows]


@router.post("/org/members", response_model=MemberOut, status_code=201)
def add_member(
    body: MemberIn,
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> MemberOut:
    """Adds someone who has already signed in once (so their account exists)."""
    user = db.scalar(select(User).where(User.email == body.email.lower()))
    if not user:
        raise NotFound("No user with that email has signed in yet. Ask them to sign in once.")
    exists = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.org_id == ctx.org_id, OrganizationMembership.user_id == user.id
        )
    )
    if exists:
        raise Conflict("Already a member")
    m = OrganizationMembership(org_id=ctx.org_id, user_id=user.id, role=body.role)
    db.add(m)
    db.flush()
    audit(db, ctx, "create", m)
    return MemberOut(user_id=user.id, email=user.email, full_name=user.full_name, role=m.role)


@router.delete("/org/members/{user_id}", status_code=204)
def remove_member(
    user_id: str,
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> None:
    m = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.org_id == ctx.org_id, OrganizationMembership.user_id == user_id
        )
    )
    if not m:
        raise NotFound("Member not found")
    if m.role == "owner":
        owners = db.scalars(
            select(OrganizationMembership).where(
                OrganizationMembership.org_id == ctx.org_id, OrganizationMembership.role == "owner"
            )
        ).all()
        if len(owners) <= 1:
            raise ValidationFailed("A business must keep at least one owner")
    audit(db, ctx, "delete", m, snapshot(m))
    db.delete(m)


@router.get("/audit")
def audit_log(
    limit: int = 100,
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
) -> list[dict[str, object]]:
    rows = db.scalars(
        select(AuditLog)
        .where(AuditLog.org_id == ctx.org_id)
        .order_by(AuditLog.created_at.desc())
        .limit(min(limit, 500))
    ).all()
    return [snapshot(r) for r in rows]
