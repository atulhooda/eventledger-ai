"""One assistant turn: user text → (deterministic fast path | LLM ⇄ tools) → reply.

Safety properties enforced here, not in the prompt:
* the model only sees registered tools for the user's role, and none of them confirm;
* a "yes" confirms exactly the drafts (and versions) presented in the previous reply, and only
  when that whole reply is a plain yes ("haan but 30 hazaar" is a change, not a yes);
* if the model fails before doing anything, the offline parser answers instead (labelled);
* every outcome reported as "saved" comes from the backend's confirm result.
"""

from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.ai import drafts, offline, tools, usage
from app.ai.llm import LlmError, Provider, configured_provider, function_response_content
from app.ai.matching import _core, phonetic
from app.ai.normalize import classify_reply
from app.ai.prompts import system_prompt
from app.ai.said import Said
from app.core.auth import OrgContext
from app.core.config import get_settings
from app.core.dates import IST, today_ist
from app.models import (
    Account,
    AiConversation,
    AiDraft,
    AiMessage,
    Client,
    Event,
    Organization,
    TransactionCategory,
    User,
    Vendor,
)
from app.models.ai import OPEN_DRAFT

MAX_TOOL_RESULT_CHARS = 6000


@dataclass
class TurnInput:
    text: str
    language: str = "auto"  # auto | en | hi | mr
    page_event_id: uuid.UUID | None = None
    mode: str | None = None  # chat | daily | review (defaults to the conversation's)
    source: str = "text"  # text | voice
    client_key: str | None = None
    transcript_info: dict[str, Any] | None = None


@dataclass
class Providers:
    """Injected in tests; production builds the configured one."""

    llm: Provider | None = None
    allow_offline: bool = True
    extra: dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------- conversations


def purge_expired(db: Session, ctx: OrgContext) -> None:
    days = get_settings().ai_conversation_retention_days
    if days > 0:
        cutoff = datetime.now(IST) - timedelta(days=days)
        db.execute(
            delete(AiConversation).where(
                AiConversation.org_id == ctx.org_id, AiConversation.updated_at < cutoff
            )
        )


def new_conversation(db: Session, ctx: OrgContext, mode: str = "chat") -> AiConversation:
    purge_expired(db, ctx)
    c = AiConversation(org_id=ctx.org_id, user_id=ctx.user_id, mode=mode, state={})
    db.add(c)
    db.flush()
    return c


def get_conversation(db: Session, ctx: OrgContext, cid: uuid.UUID) -> AiConversation:
    from app.core.errors import NotFound

    c = db.scalar(
        select(AiConversation).where(
            AiConversation.id == cid,
            AiConversation.org_id == ctx.org_id,
            AiConversation.user_id == ctx.user_id,
        )
    )
    if c is None:
        raise NotFound("Conversation not found")
    return c


# ---------------------------------------------------------------- serialisation


def draft_out(db: Session, d: AiDraft) -> dict[str, Any]:
    names = drafts.names_for(db, d.payload)
    return {
        "id": str(d.id),
        "kind": d.kind,
        "status": d.status,
        "version": d.version,
        "source": d.source,
        "batch_id": str(d.batch_id) if d.batch_id else None,
        "document_id": str(d.document_id) if d.document_id else None,
        "title": drafts.title(db, d, names),
        "payload": drafts.public_payload(d.payload),
        "names": names,
        "issues": d.issues,
        "result": d.result,
        "error": d.error,
        "created_at": d.created_at.isoformat() if d.created_at else None,
    }


def message_out(m: AiMessage) -> dict[str, Any]:
    return {
        "id": str(m.id),
        "seq": m.seq,
        "role": m.role,
        "text": m.text,
        "payload": m.payload or {},
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


def open_drafts(db: Session, ctx: OrgContext, conv: AiConversation) -> list[AiDraft]:
    return list(
        db.scalars(
            select(AiDraft)
            .where(
                AiDraft.org_id == ctx.org_id,
                AiDraft.user_id == ctx.user_id,
                AiDraft.conversation_id == conv.id,
                AiDraft.status.in_(OPEN_DRAFT),
            )
            .order_by(AiDraft.created_at)
        ).all()
    )


# ---------------------------------------------------------------- language & phrases


def reply_language(inp: TurnInput) -> str:
    if inp.language in ("en", "hi", "mr"):
        return inp.language
    return offline._lang(inp.text)


PH: dict[str, dict[str, str]] = {
    "saved": {
        "en": "Saved {n}.",
        "hinglish": "{n} save ho gaya.",
        "hi": "{n} सेव हो गया।",
        "mr": "{n} जतन केले.",
    },
    "one": {"en": "1 entry", "hinglish": "1 entry", "hi": "1 एंट्री", "mr": "1 नोंद"},
    "many": {"en": "{k} entries", "hinglish": "{k} entries", "hi": "{k} एंट्री", "mr": "{k} नोंदी"},
    "not_saved": {
        "en": "Not saved: {x}",
        "hinglish": "Save nahi hua: {x}",
        "hi": "सेव नहीं हुआ: {x}",
        "mr": "जतन झाले नाही: {x}",
    },
    "stale": {
        "en": "{x} changed after you reviewed it — please check it and confirm again.",
        "hinglish": "{x} badal gaya hai — ek baar dekh kar phir confirm kijiye.",
        "hi": "{x} बदल गया है — एक बार देखकर फिर से पुष्टि कीजिए।",
        "mr": "{x} बदलले आहे — पुन्हा तपासून खात्री करा.",
    },
    "cancelled": {
        "en": "Okay, discarded. Nothing was saved.",
        "hinglish": "Theek hai, cancel kar diya. Kuch save nahi hua.",
        "hi": "ठीक है, रद्द कर दिया। कुछ सेव नहीं हुआ।",
        "mr": "ठीक आहे, रद्द केले. काहीही जतन झाले नाही.",
    },
    "nothing": {
        "en": "There is nothing waiting to be saved.",
        "hinglish": "Abhi save karne ke liye kuch nahi hai.",
        "hi": "अभी सेव करने के लिए कुछ नहीं है।",
        "mr": "जतन करण्यासाठी काहीही नाही.",
    },
    "fallback": {
        "en": "(AI service unavailable — answered in basic mode.)",
        "hinglish": "(AI service abhi available nahi — basic mode se jawab.)",
        "hi": "(AI सेवा अभी उपलब्ध नहीं — बेसिक मोड से जवाब।)",
        "mr": "(AI सेवा सध्या उपलब्ध नाही — बेसिक मोडमधून उत्तर.)",
    },
    "midway": {
        "en": "The AI service stopped midway. Please review what is ready below.",
        "hinglish": "AI service beech mein ruk gayi. Neeche jo taiyaar hai woh dekh lijiye.",
        "hi": "AI सेवा बीच में रुक गई। नीचे जो तैयार है वह देख लीजिए।",
        "mr": "AI सेवा मध्येच थांबली. खाली जे तयार आहे ते तपासा.",
    },
}


def say(lang: str, key: str, **kw: Any) -> str:
    return PH[key].get(lang, PH[key]["en"]).format(**kw)


# ---------------------------------------------------------------- confirmations


def confirmation_reply(lang: str, outcomes: list[dict[str, Any]], titles: dict[str, str]) -> str:
    saved = [o for o in outcomes if o["saved"]]
    lines = []
    if saved:
        n = say(lang, "one") if len(saved) == 1 else say(lang, "many", k=len(saved))
        lines.append(say(lang, "saved", n=n))
    for o in outcomes:
        t = titles.get(o["id"], "")
        if o["status"] == "stale":
            lines.append(say(lang, "stale", x=t))
        elif not o["saved"]:
            lines.append(say(lang, "not_saved", x=f"{t} — {o.get('message') or o['status']}"))
    return " ".join(lines) or say(lang, "nothing")


def confirm_drafts(
    db: Session,
    ctx: OrgContext,
    items: list[tuple[uuid.UUID, int]],
    conversation_id: uuid.UUID | None,
) -> list[dict[str, Any]]:
    outcomes = drafts.confirm_many(db, ctx, items)
    for o in outcomes:
        if o["status"] in ("saved", "failed"):
            usage.record(
                db,
                ctx,
                "engageo",
                "action",
                conversation_id=conversation_id,
                model=o.get("kind"),
                success=o["saved"],
                error_code=None if o["saved"] else "failed",
            )
    return outcomes


# ---------------------------------------------------------------- context


def _lexicon(db: Session, ctx: OrgContext) -> list[offline.LexEntry]:
    def keys(*names: str | None) -> list[list[str]]:
        return [phonetic(_core(n)).split() for n in names if n]

    out: list[offline.LexEntry] = []
    for ev, cname in db.execute(
        select(Event, Client.name)
        .outerjoin(Client, Client.id == Event.client_id)
        .where(Event.org_id == ctx.org_id, Event.status != "cancelled")
    ).all():
        out.append(
            offline.LexEntry(
                "event", ev.id, ev.name, keys(ev.name, *ev.aliases), cname, ev.start_date
            )
        )
    for c in db.scalars(
        select(Client).where(Client.org_id == ctx.org_id, Client.is_active.is_(True))
    ):
        out.append(offline.LexEntry("client", c.id, c.name, keys(c.name, *c.aliases)))
    for v in db.scalars(
        select(Vendor).where(Vendor.org_id == ctx.org_id, Vendor.is_active.is_(True))
    ):
        out.append(offline.LexEntry("vendor", v.id, v.name, keys(v.name, *v.aliases)))
    return out


def keyterms(db: Session, ctx: OrgContext) -> list[str]:
    """Names to bias speech recognition towards (Sarvam `keyterms`, max 50)."""
    names: list[str] = []
    names += db.scalars(
        select(Event.name)
        .where(Event.org_id == ctx.org_id, Event.status != "cancelled")
        .order_by(Event.start_date.desc().nulls_last())
        .limit(20)
    ).all()
    names += db.scalars(
        select(Vendor.name).where(Vendor.org_id == ctx.org_id, Vendor.is_active.is_(True)).limit(15)
    ).all()
    names += db.scalars(
        select(Client.name).where(Client.org_id == ctx.org_id, Client.is_active.is_(True)).limit(15)
    ).all()
    return list(dict.fromkeys(names))[:50]


def _history(db: Session, conv: AiConversation, turns: int) -> list[dict[str, Any]]:
    rows = list(
        db.scalars(
            select(AiMessage)
            .where(AiMessage.conversation_id == conv.id, AiMessage.role == "assistant")
            .order_by(AiMessage.seq.desc())
            .limit(turns)
        ).all()
    )
    out: list[dict[str, Any]] = []
    for m in reversed(rows):
        out.extend(m.llm_contents or [])
    return out


def _recent_user_texts(db: Session, conv: AiConversation, n: int = 6) -> list[str]:
    return list(
        db.scalars(
            select(AiMessage.text)
            .where(AiMessage.conversation_id == conv.id, AiMessage.role == "user")
            .order_by(AiMessage.seq.desc())
            .limit(n)
        ).all()
    )


def _clip(result: dict[str, Any]) -> dict[str, Any]:
    s = json.dumps(result, ensure_ascii=False, default=str)
    if len(s) <= MAX_TOOL_RESULT_CHARS:
        return json.loads(s)
    return {"truncated": True, "data": s[:MAX_TOOL_RESULT_CHARS]}


def _fold(db: Session, conv: AiConversation, provider: Provider | None, turns: int) -> None:
    """Fold turns that drop out of the replay window into a short summary."""
    n = db.scalar(
        select(func.count())
        .select_from(AiMessage)
        .where(AiMessage.conversation_id == conv.id, AiMessage.role == "assistant")
    )
    if not n or n <= turns or (n - turns) % 4 != 1:
        return
    old = list(
        db.scalars(
            select(AiMessage)
            .where(AiMessage.conversation_id == conv.id)
            .order_by(AiMessage.seq)
            .limit(max(0, (n - turns) * 2))
        ).all()
    )
    transcript = "\n".join(f"{m.role}: {m.text[:300]}" for m in old)
    if provider is not None:
        try:
            res = provider.generate(
                system="Summarise this conversation in at most 3 short sentences. Keep names "
                "of events, clients, vendors and any pending questions. "
                "No numbers you were not given.",
                contents=[{"role": "user", "parts": [{"text": transcript[-8000:]}]}],
            )
            conv.summary = res.text[:800]
            return
        except LlmError:
            pass
    conv.summary = transcript[-600:]


# ---------------------------------------------------------------- the turn


def handle(
    db: Session,
    ctx: OrgContext,
    conv: AiConversation,
    inp: TurnInput,
    providers: Providers | None = None,
) -> dict[str, Any]:
    t_start = time.monotonic()
    providers = providers or Providers()
    text = (inp.text or "").strip()[:4000]
    mode = inp.mode or conv.mode or "chat"
    lang = reply_language(inp)

    if inp.client_key:
        prior = db.scalar(
            select(AiMessage).where(
                AiMessage.conversation_id == conv.id, AiMessage.client_key == inp.client_key
            )
        )
        if prior is not None:
            reply = db.scalar(
                select(AiMessage).where(
                    AiMessage.conversation_id == conv.id, AiMessage.seq == prior.seq + 1
                )
            )
            if reply is not None:
                return _turn_out(db, ctx, conv, prior, reply)

    seq = (
        db.scalar(select(func.max(AiMessage.seq)).where(AiMessage.conversation_id == conv.id)) or 0
    ) + 1
    user_msg = AiMessage(
        org_id=ctx.org_id,
        conversation_id=conv.id,
        seq=seq,
        role="user",
        text=text,
        client_key=inp.client_key,
        payload={
            "source": inp.source,
            **({"stt": inp.transcript_info} if inp.transcript_info else {}),
        },
    )
    db.add(user_msg)
    if not conv.title:
        conv.title = text[:80]
    if inp.language != "auto":
        conv.language = inp.language
    db.flush()

    state = dict(conv.state or {})
    awaiting = [(uuid.UUID(a["id"]), int(a["version"])) for a in state.get("awaiting", [])]
    verdict = classify_reply(text) if awaiting else None
    payload: dict[str, Any] = {"language": lang, "provider": "engageo"}
    llm_contents: list[dict[str, Any]] | None = None
    touched: dict[str, AiDraft] = {}
    reply_text = ""
    turn = tools.Turn()

    if verdict == "yes":
        titles = {}
        for did, _ in awaiting:
            d = db.get(AiDraft, did)
            if d is not None and d.org_id == ctx.org_id:
                titles[str(did)] = drafts.title(db, d)
        outcomes = confirm_drafts(db, ctx, awaiting, conv.id)
        reply_text = confirmation_reply(lang, outcomes, titles)
        payload["outcomes"] = outcomes
        payload["confirmed_by"] = "voice" if inp.source == "voice" else "reply"
        for did, _ in awaiting:
            d = db.get(AiDraft, did)
            if d is not None:
                touched[str(did)] = d
        state["awaiting"] = [
            {"id": str(d.id), "version": d.version} for d in touched.values() if d.status == "ready"
        ]
    elif verdict == "no":
        for did, _ in awaiting:
            d = db.get(AiDraft, did)
            if (
                d is not None
                and d.org_id == ctx.org_id
                and d.user_id == ctx.user_id
                and d.status in OPEN_DRAFT
            ):
                drafts.cancel(db, ctx, d)
                touched[str(d.id)] = d
        reply_text = say(lang, "cancelled")
        state["awaiting"] = []
    else:
        reply_text, llm_contents, provider_name, fallback = _llm_turn(
            db, ctx, conv, inp, text, mode, lang, providers, turn
        )
        payload["provider"] = provider_name
        if fallback:
            payload["fallback"] = True
        touched = turn.drafts
        focus = dict(state.get("focus") or {})
        focus.update(turn.focus)
        state["focus"] = focus
        if touched:
            # Present every ready draft of this conversation; "yes" will confirm exactly these.
            state["awaiting"] = [
                {"id": str(d.id), "version": d.version}
                for d in open_drafts(db, ctx, conv)
                if d.status == "ready"
            ]
        else:
            state["awaiting"] = []

    conv.state = state
    conv.updated_at = datetime.now(IST)
    payload.update(
        {
            "cards": turn.cards,
            "actions": turn.actions,
            "drafts": [draft_out(db, d) for d in touched.values()],
            "awaiting": state.get("awaiting", []),
            "mode": mode,
        }
    )
    reply = AiMessage(
        org_id=ctx.org_id,
        conversation_id=conv.id,
        seq=seq + 1,
        role="assistant",
        text=reply_text,
        llm_contents=llm_contents,
        payload=payload,
    )
    db.add(reply)
    usage.record(
        db,
        ctx,
        "engageo",
        "turn",
        conversation_id=conv.id,
        latency_ms=int((time.monotonic() - t_start) * 1000),
        is_voice=inp.source == "voice",
        model=payload["provider"],
    )
    db.flush()
    return _turn_out(db, ctx, conv, user_msg, reply)


def _turn_out(
    db: Session, ctx: OrgContext, conv: AiConversation, user_msg: AiMessage, reply: AiMessage
) -> dict[str, Any]:
    return {
        "conversation_id": str(conv.id),
        "user_message": message_out(user_msg),
        "message": message_out(reply),
        "open_drafts": [draft_out(db, d) for d in open_drafts(db, ctx, conv)],
        "awaiting": (conv.state or {}).get("awaiting", []),
    }


def _context(
    db: Session, ctx: OrgContext, conv: AiConversation, inp: TurnInput, mode: str, lang: str
) -> str:
    s = get_settings()
    org = db.get(Organization, ctx.org_id)
    user = db.get(User, ctx.user_id)
    page = None
    if inp.page_event_id:
        ev = db.get(Event, inp.page_event_id)
        if ev is not None and ev.org_id == ctx.org_id:
            page = {"id": str(ev.id), "name": ev.name}
    cats = db.execute(
        select(TransactionCategory.name, TransactionCategory.kind).where(
            TransactionCategory.org_id == ctx.org_id, TransactionCategory.is_active.is_(True)
        )
    ).all()
    accts = db.scalars(
        select(Account.name).where(
            Account.org_id == ctx.org_id,
            Account.is_money_account.is_(True),
            Account.is_active.is_(True),
        )
    ).all()
    return system_prompt(
        app_name=s.app_name,
        org_name=org.name if org else "",
        user_name=(user.full_name if user else None) or "the owner",
        role=ctx.role,
        today=today_ist(),
        fy_start_month=org.fy_start_month if org else 4,
        language=lang if inp.language != "auto" else "auto",
        mode=mode,
        page=page,
        focus=(conv.state or {}).get("focus") or {},
        open_drafts=[drafts.for_model(db, d) for d in open_drafts(db, ctx, conv)],
        expense_categories=[n for n, k in cats if k == "expense"],
        income_categories=[n for n, k in cats if k == "income"],
        accounts=list(accts),
        summary=conv.summary,
    )


def _offline_provider(
    db: Session, ctx: OrgContext, conv: AiConversation, inp: TurnInput
) -> offline.OfflineProvider:
    lex = _lexicon(db, ctx)
    page = next((e for e in lex if inp.page_event_id and e.id == inp.page_event_id), None)
    focus = ((conv.state or {}).get("focus") or {}).get("event", {}).get("name")
    return offline.OfflineProvider(lex, today_ist(), page_event=page, focus_event=focus)


def _llm_turn(
    db: Session,
    ctx: OrgContext,
    conv: AiConversation,
    inp: TurnInput,
    text: str,
    mode: str,
    lang: str,
    providers: Providers,
    turn: tools.Turn,
) -> tuple[str, list[dict[str, Any]], str, bool]:
    s = get_settings()
    primary: Provider | None = providers.llm or configured_provider(s)
    use: Provider = primary or _offline_provider(db, ctx, conv, inp)
    fallback = False
    batch = uuid.uuid4() if mode == "daily" else None
    tc = tools.ToolCtx(
        db=db,
        ctx=ctx,
        conversation=conv,
        page_event_id=inp.page_event_id,
        source="daily" if mode == "daily" else "chat",
        batch_id=batch,
        turn=turn,
        said=Said(
            text,
            _recent_user_texts(db, conv),
            lambda: [e.name for _, e in offline.spot(text, _lexicon(db, ctx), ("vendor",))],
        ),
    )
    user_content = {"role": "user", "parts": [{"text": text}]}

    def run(provider: Provider) -> tuple[str, list[dict[str, Any]]]:
        is_offline = getattr(provider, "name", "") == "offline"
        if is_offline:
            tc.default_event_id = inp.page_event_id
            tc.said = None  # the offline parser already works from the words themselves
        system = _context(db, ctx, conv, inp, mode, lang)
        history = [] if is_offline else _history(db, conv, s.ai_history_turns)
        this_turn: list[dict[str, Any]] = [user_content]
        decls = tools.declarations(ctx)
        for _ in range(max(1, s.ai_max_tool_rounds)):
            try:
                res = provider.generate(system=system, contents=history + this_turn, tools=decls)
            except LlmError as e:
                usage.record(
                    db,
                    ctx,
                    provider.name,
                    "llm",
                    conversation_id=conv.id,
                    model=provider.model,
                    success=False,
                    error_code=e.code,
                    is_voice=inp.source == "voice",
                )
                raise
            usage.record(
                db,
                ctx,
                provider.name,
                "llm",
                conversation_id=conv.id,
                model=res.model or provider.model,
                input_tokens=res.input_tokens,
                output_tokens=res.output_tokens,
                latency_ms=res.latency_ms,
                is_voice=inp.source == "voice",
            )
            this_turn.append(res.content)
            if not res.calls:
                return res.text, this_turn
            results = [_clip(tools.call(tc, c.name, c.args)) for c in res.calls]
            this_turn.append(function_response_content(res.calls, results))
        # Out of rounds: answer from what the tools produced.
        last = [
            p["functionResponse"] for p in this_turn[-1].get("parts", []) if "functionResponse" in p
        ]
        return offline.compose_reply(last, text), this_turn

    try:
        reply, contents = run(use)
    except LlmError:
        if not providers.allow_offline or getattr(use, "name", "") == "offline":
            raise
        if turn.tools_called:
            # Something already happened this turn: don't redo it, just report it.
            return say(lang, "midway"), [user_content], use.name, True
        fallback = True
        use = _offline_provider(db, ctx, conv, inp)
        reply, contents = run(use)
        reply = f"{reply}\n{say(lang, 'fallback')}"
    if not reply.strip():
        reply = offline.compose_reply([], text) or "…"
    if getattr(use, "name", "") != "offline":
        _fold(db, conv, use, s.ai_history_turns)
    return reply, contents, use.name, fallback
