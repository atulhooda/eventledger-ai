"""AI usage and latency accounting. Prices come from settings (never hardcoded here)."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import case, func, literal_column, select
from sqlalchemy.orm import Session

from app.core.auth import OrgContext
from app.core.config import get_settings
from app.core.dates import IST
from app.models import AiUsageEvent

MICRO = Decimal(1_000_000)


def estimate_micro_inr(
    provider: str, operation: str, *, audio_ms: int = 0, chars: int = 0, tin: int = 0, tout: int = 0
) -> int:
    s = get_settings()
    inr = Decimal(0)
    if provider == "sarvam" and operation == "stt":
        inr = Decimal(s.price_sarvam_stt_inr_per_min) * Decimal(audio_ms) / Decimal(60_000)
    elif provider == "sarvam" and operation == "tts":
        inr = Decimal(s.price_sarvam_tts_inr_per_1k_chars) * Decimal(chars) / Decimal(1000)
    elif provider == "sarvam" and operation in ("llm", "vision"):
        inr = (
            Decimal(s.price_sarvam_llm_input_inr_per_1m) * Decimal(tin)
            + Decimal(s.price_sarvam_llm_output_inr_per_1m) * Decimal(tout)
        ) / MICRO
    elif provider == "gemini":
        usd = (
            Decimal(s.price_gemini_input_usd_per_1m) * Decimal(tin)
            + Decimal(s.price_gemini_output_usd_per_1m) * Decimal(tout)
        ) / Decimal(1_000_000)
        inr = usd * Decimal(s.usd_to_inr)
    return int((inr * MICRO).quantize(Decimal(1)))


def record(
    db: Session,
    ctx: OrgContext,
    provider: str,
    operation: str,
    *,
    conversation_id: uuid.UUID | None = None,
    model: str | None = None,
    audio_ms: int = 0,
    chars: int = 0,
    input_tokens: int = 0,
    output_tokens: int = 0,
    latency_ms: int = 0,
    success: bool = True,
    error_code: str | None = None,
    is_voice: bool = False,
) -> None:
    db.add(
        AiUsageEvent(
            org_id=ctx.org_id,
            user_id=ctx.user_id,
            conversation_id=conversation_id,
            provider=provider,
            operation=operation,
            model=model,
            audio_ms=audio_ms,
            chars=chars,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=latency_ms,
            success=success,
            error_code=error_code,
            is_voice=is_voice,
            cost_micro_inr=estimate_micro_inr(
                provider,
                operation,
                audio_ms=audio_ms,
                chars=chars,
                tin=input_tokens,
                tout=output_tokens,
            )
            if success
            else 0,
        )
    )


def summary(db: Session, ctx: OrgContext, date_from: date, date_to: date) -> dict[str, Any]:
    start = datetime.combine(date_from, time.min, IST)
    end = datetime.combine(date_to + timedelta(days=1), time.min, IST)
    base = (AiUsageEvent.org_id == ctx.org_id) & AiUsageEvent.created_at.between(start, end)
    rows = db.execute(
        select(
            AiUsageEvent.provider,
            AiUsageEvent.operation,
            func.count(),
            func.sum(case((AiUsageEvent.success.is_(False), 1), else_=0)),
            func.coalesce(func.sum(AiUsageEvent.audio_ms), 0),
            func.coalesce(func.sum(AiUsageEvent.chars), 0),
            func.coalesce(func.sum(AiUsageEvent.input_tokens), 0),
            func.coalesce(func.sum(AiUsageEvent.output_tokens), 0),
            func.coalesce(func.avg(case((AiUsageEvent.success, AiUsageEvent.latency_ms))), 0),
            func.coalesce(func.sum(AiUsageEvent.cost_micro_inr), 0),
        )
        .where(base)
        .group_by(AiUsageEvent.provider, AiUsageEvent.operation)
    ).all()
    ops: dict[str, dict[str, Any]] = {}
    total_cost = 0
    for prov, op, n, failed, audio, chars, tin, tout, avg_lat, cost in rows:
        key = f"{prov}:{op}"
        ops[key] = {
            "provider": prov,
            "operation": op,
            "requests": int(n),
            "failed": int(failed or 0),
            "audio_seconds": int(audio) // 1000,
            "chars": int(chars),
            "input_tokens": int(tin),
            "output_tokens": int(tout),
            "avg_latency_ms": int(avg_lat or 0),
            "cost_micro_inr": int(cost),
        }
        total_cost += int(cost)
    voice_sessions = db.scalar(
        select(func.count(func.distinct(AiUsageEvent.conversation_id))).where(
            base, AiUsageEvent.is_voice.is_(True)
        )
    )
    turns = ops.get("engageo:turn", {})
    actions = ops.get("engageo:action", {})
    # One literal expression, so GROUP BY and SELECT match (bound params would differ).
    ist_day = func.date(
        func.timezone(literal_column("'Asia/Kolkata'"), AiUsageEvent.created_at)
    ).label("day")
    daily = db.execute(
        select(ist_day, func.coalesce(func.sum(AiUsageEvent.cost_micro_inr), 0), func.count())
        .where(base)
        .group_by(ist_day)
        .order_by(ist_day)
    ).all()
    return {
        "date_from": date_from,
        "date_to": date_to,
        "voice_sessions": int(voice_sessions or 0),
        "turns": turns.get("requests", 0),
        "avg_turn_latency_ms": turns.get("avg_latency_ms", 0),
        "actions_saved": actions.get("requests", 0) - actions.get("failed", 0),
        "actions_failed": actions.get("failed", 0),
        "estimated_cost_micro_inr": total_cost,
        "operations": sorted(ops.values(), key=lambda o: (o["provider"], o["operation"])),
        "daily": [{"date": d, "cost_micro_inr": int(c), "requests": int(n)} for d, c, n in daily],
        "pricing": {
            "sarvam_stt_inr_per_min": get_settings().price_sarvam_stt_inr_per_min,
            "sarvam_tts_inr_per_1k_chars": get_settings().price_sarvam_tts_inr_per_1k_chars,
            "sarvam_llm_input_inr_per_1m": get_settings().price_sarvam_llm_input_inr_per_1m,
            "sarvam_llm_output_inr_per_1m": get_settings().price_sarvam_llm_output_inr_per_1m,
            "gemini_input_usd_per_1m": get_settings().price_gemini_input_usd_per_1m,
            "gemini_output_usd_per_1m": get_settings().price_gemini_output_usd_per_1m,
            "usd_to_inr": get_settings().usd_to_inr,
        },
    }
