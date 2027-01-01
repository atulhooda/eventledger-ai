"""Quotations and work orders. Thin router: parse → services.documents → map errors."""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.db import get_db
from app.models import ClientDocument, Event
from app.schemas.documents import (
    DocDuplicateIn,
    DocIn,
    DocKind,
    DocOut,
    DocPatch,
    DocStatus,
    DocStatusIn,
    DocSummary,
    ExpenditureLine,
)
from app.services import documents as svc
from app.services.common import get_in_org

router = APIRouter()

IdemKey = Annotated[str | None, Header(alias="Idempotency-Key", max_length=100)]


@router.get("/documents", response_model=list[DocSummary])
def list_documents(
    ctx: Ctx,
    kind: DocKind | None = None,
    status: DocStatus | None = None,
    client_id: uuid.UUID | None = None,
    event_id: uuid.UUID | None = None,
    db: Session = Depends(get_db, scope="function"),
) -> list[DocSummary]:
    q = select(ClientDocument).where(ClientDocument.org_id == ctx.org_id)
    if kind:
        q = q.where(ClientDocument.kind == kind)
    if status:
        q = q.where(ClientDocument.status == status)
    if client_id:
        q = q.where(ClientDocument.client_id == client_id)
    if event_id:
        q = q.where(ClientDocument.event_id == event_id)
    docs = list(
        db.scalars(
            q.order_by(ClientDocument.doc_date.desc(), ClientDocument.created_at.desc()).limit(500)
        )
    )
    return svc.summaries(db, docs)


@router.post("/documents", response_model=DocOut, status_code=201)
def create_document(
    body: DocIn,
    response: Response,
    ctx: Ctx,
    idempotency_key: IdemKey = None,
    db: Session = Depends(get_db, scope="function"),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> DocOut:
    doc, created = svc.create(db, ctx, body, idempotency_key)
    if not created:
        response.status_code = 200
    return svc.detail(db, ctx, doc)


@router.get("/documents/{doc_id}", response_model=DocOut)
def get_document(
    doc_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> DocOut:
    return svc.detail(db, ctx, get_in_org(db, ClientDocument, doc_id, ctx, "Document"))


@router.patch("/documents/{doc_id}", response_model=DocOut)
def update_document(
    doc_id: uuid.UUID,
    body: DocPatch,
    ctx: Ctx,
    db: Session = Depends(get_db, scope="function"),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> DocOut:
    doc = get_in_org(db, ClientDocument, doc_id, ctx, "Document")
    return svc.detail(db, ctx, svc.update(db, ctx, doc, body))


@router.post("/documents/{doc_id}/status", response_model=DocOut)
def set_document_status(
    doc_id: uuid.UUID,
    body: DocStatusIn,
    ctx: Ctx,
    db: Session = Depends(get_db, scope="function"),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> DocOut:
    doc = get_in_org(db, ClientDocument, doc_id, ctx, "Document")
    return svc.detail(db, ctx, svc.set_status(db, ctx, doc, body))


@router.post("/documents/{doc_id}/duplicate", response_model=DocOut, status_code=201)
def duplicate_document(
    doc_id: uuid.UUID,
    body: DocDuplicateIn,
    ctx: Ctx,
    db: Session = Depends(get_db, scope="function"),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> DocOut:
    doc = get_in_org(db, ClientDocument, doc_id, ctx, "Document")
    return svc.detail(db, ctx, svc.duplicate(db, ctx, doc, body.kind))


@router.delete("/documents/{doc_id}", status_code=204)
def delete_document(
    doc_id: uuid.UUID,
    ctx: Ctx,
    db: Session = Depends(get_db, scope="function"),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> Response:
    svc.delete(db, ctx, get_in_org(db, ClientDocument, doc_id, ctx, "Document"))
    return Response(status_code=204)


@router.get("/events/{event_id}/expenditure-lines", response_model=list[ExpenditureLine])
def event_expenditure_lines(
    event_id: uuid.UUID,
    ctx: Ctx,
    group: Literal["category", "item"] = "category",
    db: Session = Depends(get_db, scope="function"),
) -> list[ExpenditureLine]:
    ev = get_in_org(db, Event, event_id, ctx, "Event")
    return svc.expenditure_lines(db, ctx, ev, group)
