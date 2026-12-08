"""AI assistant API. Thin: parse → orchestrator/drafts/speech/receipts → map errors."""

from __future__ import annotations

import time
import uuid
from collections import defaultdict, deque
from datetime import date, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, Header, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import drafts, orchestrator, receipts, tools, usage
from app.ai.llm import LlmError
from app.ai.orchestrator import Providers, TurnInput
from app.ai.speech import SarvamClient, SpeechError, tts_language
from app.core.auth import Ctx, OrgContext, Permission, require
from app.core.config import get_settings
from app.core.dates import today_ist
from app.core.db import get_db
from app.core.errors import NotFound, RateLimited, ServiceUnavailable, ValidationFailed
from app.models import AiConversation, AiDocument, AiDraft, AiMessage, TransactionCategory
from app.models.ai import OPEN_DRAFT

router = APIRouter(prefix="/ai", tags=["ai"])

# ---------------------------------------------------------------- dependencies

_ai_hits: dict[uuid.UUID, deque[float]] = defaultdict(deque)


def ai_rate_limit(ctx: Ctx) -> OrgContext:
    limit = get_settings().ai_rate_limit_per_minute
    if limit > 0:
        now = time.monotonic()
        q = _ai_hits[ctx.user_id]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= limit:
            raise RateLimited("Too many assistant requests. Please wait a moment.")
        q.append(now)
    return ctx


AiCtx = Annotated[OrgContext, Depends(ai_rate_limit)]


def get_providers() -> Providers:
    return Providers()


def get_speech() -> SarvamClient:
    return SarvamClient(get_settings())


# ---------------------------------------------------------------- status & conversations


@router.get("/status")
def status(ctx: Ctx) -> dict[str, Any]:
    s = get_settings()
    return {
        "llm": "gemini" if s.llm_configured else "offline",
        "llm_model": s.gemini_model if s.llm_configured else "rules-v1",
        "speech": s.speech_configured,
        "stt_model": s.sarvam_stt_model,
        "tts_model": s.sarvam_tts_model,
        "receipts": s.llm_configured,
        "max_audio_seconds": s.ai_max_audio_seconds,
        "store_voice_recordings": s.store_voice_recordings,
        "tools": [t for t in tools.REGISTRY if drafts.can(ctx, tools.REGISTRY[t].perm)],
    }


class ConversationIn(BaseModel):
    mode: Literal["chat", "daily", "review"] = "chat"


@router.post("/conversations", status_code=201)
def create_conversation(
    body: ConversationIn, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> dict[str, Any]:
    c = orchestrator.new_conversation(db, ctx, body.mode)
    return {"id": str(c.id), "mode": c.mode, "title": c.title, "messages": [], "open_drafts": []}


@router.get("/conversations")
def list_conversations(
    ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(AiConversation)
        .where(AiConversation.org_id == ctx.org_id, AiConversation.user_id == ctx.user_id)
        .order_by(AiConversation.updated_at.desc())
        .limit(30)
    ).all()
    return [
        {"id": str(c.id), "mode": c.mode, "title": c.title, "updated_at": c.updated_at.isoformat()}
        for c in rows
    ]


@router.get("/conversations/{cid}")
def get_conversation(
    cid: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> dict[str, Any]:
    c = orchestrator.get_conversation(db, ctx, cid)
    msgs = db.scalars(
        select(AiMessage).where(AiMessage.conversation_id == c.id).order_by(AiMessage.seq)
    ).all()
    return {
        "id": str(c.id),
        "mode": c.mode,
        "title": c.title,
        "messages": [orchestrator.message_out(m) for m in msgs],
        "open_drafts": [
            orchestrator.draft_out(db, d) for d in orchestrator.open_drafts(db, ctx, c)
        ],
        "awaiting": (c.state or {}).get("awaiting", []),
    }


@router.delete("/conversations/{cid}", status_code=204)
def delete_conversation(
    cid: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> Response:
    c = orchestrator.get_conversation(db, ctx, cid)
    db.delete(c)
    return Response(status_code=204)


class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=4000)
    language: Literal["auto", "en", "hi", "mr"] = "auto"
    page_event_id: uuid.UUID | None = None
    mode: Literal["chat", "daily", "review"] | None = None


def _run(
    db: Session, ctx: OrgContext, conv: AiConversation, inp: TurnInput, providers: Providers
) -> dict[str, Any]:
    try:
        return orchestrator.handle(db, ctx, conv, inp, providers)
    except LlmError as e:
        raise ServiceUnavailable(f"The assistant is unavailable right now ({e.message})") from e


@router.post("/conversations/{cid}/messages")
def send_message(
    cid: uuid.UUID,
    body: MessageIn,
    ctx: AiCtx,
    db: Session = Depends(get_db, scope="function"),
    providers: Providers = Depends(get_providers),
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    conv = orchestrator.get_conversation(db, ctx, cid)
    inp = TurnInput(
        text=body.text,
        language=body.language,
        page_event_id=body.page_event_id,
        mode=body.mode,
        source="text",
        client_key=idempotency_key,
    )
    return _run(db, ctx, conv, inp, providers)


@router.post("/conversations/{cid}/voice")
async def send_voice(
    cid: uuid.UUID,
    ctx: AiCtx,
    audio: UploadFile = File(...),
    language: Literal["auto", "en", "hi", "mr"] = Form("auto"),
    page_event_id: uuid.UUID | None = Form(None),
    mode: Literal["chat", "daily", "review"] | None = Form(None),
    db: Session = Depends(get_db, scope="function"),
    providers: Providers = Depends(get_providers),
    speech: SarvamClient = Depends(get_speech),
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    s = get_settings()
    conv = orchestrator.get_conversation(db, ctx, cid)
    data = await audio.read()
    if len(data) > (s.ai_max_audio_seconds + 5) * 32_000 + 1024:
        raise ValidationFailed(f"Recording is longer than {s.ai_max_audio_seconds // 60} minutes")
    if len(data) < 1000:
        raise ValidationFailed("The recording is empty — hold the mic button while you speak")
    try:
        stt = speech.stt(
            data,
            audio.content_type or "audio/wav",
            None if language == "auto" else language,
            orchestrator.keyterms(db, ctx),
        )
    except SpeechError as e:
        usage.record(
            db,
            ctx,
            "sarvam",
            "stt",
            conversation_id=conv.id,
            success=False,
            error_code=e.code,
            is_voice=True,
            model=s.sarvam_stt_model,
        )
        db.commit()
        raise ServiceUnavailable(f"Could not transcribe the recording ({e.message})") from e
    usage.record(
        db,
        ctx,
        "sarvam",
        "stt",
        conversation_id=conv.id,
        model=s.sarvam_stt_model,
        audio_ms=stt.audio_ms,
        latency_ms=stt.latency_ms,
        is_voice=True,
    )
    if not stt.transcript.strip():
        db.commit()
        raise ValidationFailed("I couldn't hear anything clearly. Please try again.")
    lang_short = (stt.language_code or "")[:2]
    inp = TurnInput(
        text=stt.transcript,
        language=language
        if language != "auto"
        else (lang_short if lang_short in ("hi", "mr") else "auto"),
        page_event_id=page_event_id,
        mode=mode,
        source="voice",
        client_key=idempotency_key,
        transcript_info={
            "language_code": stt.language_code,
            "audio_ms": stt.audio_ms,
            "latency_ms": stt.latency_ms,
        },
    )
    out = _run(db, ctx, conv, inp, providers)
    out["transcript"] = stt.transcript
    return out


class TtsIn(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    language: Literal["auto", "en", "hi", "mr"] = "auto"
    conversation_id: uuid.UUID | None = None


@router.post("/tts")
def tts(
    body: TtsIn,
    ctx: AiCtx,
    db: Session = Depends(get_db, scope="function"),
    speech: SarvamClient = Depends(get_speech),
) -> Response:
    code = tts_language(body.text, None if body.language == "auto" else body.language)
    try:
        r = speech.tts(body.text, code)
    except SpeechError as e:
        usage.record(
            db,
            ctx,
            "sarvam",
            "tts",
            conversation_id=body.conversation_id,
            success=False,
            error_code=e.code,
            model=get_settings().sarvam_tts_model,
        )
        db.commit()
        raise ServiceUnavailable(f"Voice reply unavailable ({e.message})") from e
    usage.record(
        db,
        ctx,
        "sarvam",
        "tts",
        conversation_id=body.conversation_id,
        model=get_settings().sarvam_tts_model,
        chars=r.chars,
        latency_ms=r.latency_ms,
        is_voice=True,
    )
    return Response(content=r.audio, media_type=r.content_type)


# ---------------------------------------------------------------- drafts


@router.get("/drafts")
def list_drafts(
    ctx: Ctx,
    db: Session = Depends(get_db, scope="function"),
    status_: Annotated[Literal["open", "all"], Query(alias="status")] = "open",
    conversation_id: uuid.UUID | None = None,
) -> list[dict[str, Any]]:
    q = select(AiDraft).where(AiDraft.org_id == ctx.org_id, AiDraft.user_id == ctx.user_id)
    if status_ == "open":
        q = q.where(AiDraft.status.in_(OPEN_DRAFT))
    if conversation_id:
        q = q.where(AiDraft.conversation_id == conversation_id)
    rows = db.scalars(q.order_by(AiDraft.created_at.desc()).limit(100)).all()
    return [orchestrator.draft_out(db, d) for d in rows]


class DraftPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(description="The version the user was looking at")
    changes: drafts.DraftChanges


@router.patch("/drafts/{draft_id}")
def patch_draft(
    draft_id: uuid.UUID, body: DraftPatch, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> dict[str, Any]:
    from app.core.errors import Conflict

    d = drafts.get_own(db, ctx, draft_id, lock=True)
    if d.version != body.version:
        raise Conflict("This draft changed meanwhile — reload it")
    drafts.apply_changes(db, ctx, d, body.changes)
    _rebind(db, d)
    return orchestrator.draft_out(db, d)


def _rebind(db: Session, d: AiDraft) -> None:
    """An edit invalidates a pending spoken "yes" for the old version."""
    if not d.conversation_id:
        return
    conv = db.get(AiConversation, d.conversation_id)
    if conv is None:
        return
    st = dict(conv.state or {})
    st["awaiting"] = [a for a in st.get("awaiting", []) if a["id"] != str(d.id)]
    conv.state = st


class ConfirmItem(BaseModel):
    id: uuid.UUID
    version: int


class ConfirmIn(BaseModel):
    items: list[ConfirmItem] = Field(min_length=1, max_length=50)


@router.post("/drafts/confirm")
def confirm_drafts(
    body: ConfirmIn, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> dict[str, Any]:
    outcomes = orchestrator.confirm_drafts(db, ctx, [(i.id, i.version) for i in body.items], None)
    for i in body.items:
        d = db.get(AiDraft, i.id)
        if d is not None and d.org_id == ctx.org_id:
            _rebind(db, d)
    return {
        "outcomes": outcomes,
        "saved": sum(1 for o in outcomes if o["saved"]),
        "drafts": [
            orchestrator.draft_out(db, d)
            for d in (db.get(AiDraft, i.id) for i in body.items)
            if d is not None and d.org_id == ctx.org_id and d.user_id == ctx.user_id
        ],
    }


@router.post("/drafts/{draft_id}/cancel")
def cancel_draft(
    draft_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> dict[str, Any]:
    d = drafts.get_own(db, ctx, draft_id, lock=True)
    drafts.cancel(db, ctx, d)
    _rebind(db, d)
    return orchestrator.draft_out(db, d)


# ---------------------------------------------------------------- receipts


@router.post("/receipts", status_code=201)
async def scan_receipt(
    ctx: AiCtx,
    file: UploadFile = File(...),
    event_id: uuid.UUID | None = Form(None),
    db: Session = Depends(get_db, scope="function"),
    providers: Providers = Depends(get_providers),
    _: OrgContext = require(Permission.WRITE_TXN),
) -> dict[str, Any]:
    data = await file.read()
    doc, dup = receipts.save_document(
        db, ctx, data, file.filename or "upload", file.content_type or ""
    )
    db.commit()  # keep the stored file even if extraction fails
    cats = list(
        db.scalars(
            select(TransactionCategory.name).where(
                TransactionCategory.org_id == ctx.org_id,
                TransactionCategory.kind == "expense",
                TransactionCategory.is_active.is_(True),
            )
        ).all()
    )
    event_name = None
    if event_id:
        from app.models import Event
        from app.services.common import get_in_org

        event_name = get_in_org(db, Event, event_id, ctx, "Event").name
    try:
        ex = (
            doc.extracted
            if (dup and doc.extracted)
            else receipts.extract(db, ctx, doc, data, cats, provider=providers.llm)
        )
    except LlmError as e:
        db.commit()
        raise ServiceUnavailable(f"Could not read the bill ({e.message}). Enter it by hand.") from e
    d = receipts.draft_from_extraction(
        db, ctx, doc, ex, event=event_name, duplicate_of=doc if dup else None
    )
    return {
        "document": {
            "id": str(doc.id),
            "filename": doc.filename,
            "duplicate": dup,
            "content_type": doc.content_type,
        },
        "extracted": ex,
        "draft": orchestrator.draft_out(db, d),
    }


@router.get("/documents/{doc_id}/file")
def document_file(
    doc_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> Response:
    doc = db.get(AiDocument, doc_id)
    if doc is None or doc.org_id != ctx.org_id:
        raise NotFound("Document not found")
    return Response(
        content=receipts.storage().get(doc.storage_key),
        media_type=doc.content_type,
        headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/documents/by-transaction/{txn_id}")
def documents_for_txn(
    txn_id: uuid.UUID, ctx: Ctx, db: Session = Depends(get_db, scope="function")
) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(AiDocument).where(
            AiDocument.org_id == ctx.org_id, AiDocument.transaction_id == txn_id
        )
    ).all()
    return [{"id": str(d.id), "filename": d.filename, "content_type": d.content_type} for d in rows]


# ---------------------------------------------------------------- review & usage


@router.get("/daily-review")
def daily_review(
    ctx: Ctx, db: Session = Depends(get_db, scope="function"), on: date | None = None
) -> dict[str, Any]:
    return tools.daily_review_data(db, ctx, on or today_ist())


@router.get("/usage")
def ai_usage(
    ctx: OrgContext = require(Permission.MANAGE_ORG),
    db: Session = Depends(get_db, scope="function"),
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict[str, Any]:
    t = date_to or today_ist()
    f = date_from or t - timedelta(days=29)
    return usage.summary(db, ctx, f, t)
