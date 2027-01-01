"""GLM on Sarvam's chat API (mock transport), and the checks on what a model claims was said."""

from __future__ import annotations

import base64
import io
import json
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from PIL import Image

from app.ai import llm as llm_mod
from app.ai import usage
from app.ai.llm import (
    FunctionCall,
    GeminiProvider,
    LlmError,
    SarvamProvider,
    configured_provider,
    function_response_content,
    to_openai_messages,
)
from app.ai.media import MAX_PDF_PAGES, UnreadableFile, as_model_images
from app.ai.normalize import find_amounts, has_unread_amount
from app.core.config import get_settings
from app.core.dates import today_ist
from tests.conftest import LAKH, Api, K
from tests.test_ai_assistant import Scripted, convo, drafts_of, say, seed, use_llm  # noqa: F401


def provider(handler: Callable[[httpx.Request], httpx.Response], **kw: Any) -> SarvamProvider:
    s = get_settings().model_copy(update={"sarvam_api_key": "test-key", "ai_http_retries": 2, **kw})
    return SarvamProvider(s, httpx.Client(transport=httpx.MockTransport(handler)))


def answer(text: str | None = None, calls: list[tuple[str, str]] = (), finish: str = "stop") -> Any:  # type: ignore[assignment]
    return httpx.Response(200, json={
        "model": "glm5.3-flash",
        "choices": [{"finish_reason": finish, "message": {"role": "assistant", "content": text,
            "tool_calls": [{"id": f"c{i}", "type": "function",
                            "function": {"name": n, "arguments": a}}
                           for i, (n, a) in enumerate(calls)]}}],
        "usage": {"prompt_tokens": 1000, "completion_tokens": 100},
    })  # fmt: skip


USER = [{"role": "user", "parts": [{"text": "x"}]}]


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    waits: list[float] = []
    monkeypatch.setattr(llm_mod, "_sleep", waits.append)
    return waits


def test_sarvam_tool_round_trip_through_the_app(api: Api, use_llm: Callable[[Any], None]) -> None:  # noqa: F811
    seed(api)
    bodies: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        assert req.headers["api-subscription-key"] == "test-key"
        assert str(req.url) == "https://api.sarvam.ai/v2/chat/completions"
        bodies.append(json.loads(req.content))
        if len(bodies) == 1:
            return answer(calls=[("get_balances", "{}")] * 2, finish="tool_calls")
        return answer("Total ₹0.")

    use_llm(provider(handler))
    cid = convo(api)
    assert say(api, cid, "bank me kitna hai?")["message"]["text"] == "Total ₹0."
    first, second = bodies
    assert first["model"] == "glm5.3-flash" and first["reasoning_effort"] == "low"
    assert first["max_tokens"] > 0
    txn = next(t for t in first["tools"] if t["function"]["name"] == "draft_transaction")
    props = txn["function"]["parameters"]["properties"]
    assert props["vendor"]["type"] == ["string", "null"] and "nullable" not in json.dumps(first)
    assert "STRING" not in json.dumps(first["tools"])
    sent = second["messages"]
    assert [m["role"] for m in sent] == ["system", "user", "assistant", "tool", "tool"]
    assert [c["id"] for c in sent[2]["tool_calls"]] == [m["tool_call_id"] for m in sent[3:]]
    say(api, cid, "aur cash?")  # the stored turn replays in a valid order
    assert [m["role"] for m in bodies[2]["messages"]][-3:] == ["tool", "assistant", "user"]
    u = api.get("/ai/usage")
    op = next(o for o in u["operations"] if (o["provider"], o["operation"]) == ("sarvam", "llm"))
    assert op["requests"] == 3 and op["input_tokens"] == 3000
    assert op["cost_micro_inr"] == 3 * 18_000  # 1000 × ₹13.5/M + 100 × ₹45/M


def test_history_stored_by_gemini_without_ids_still_replays() -> None:
    call = {"role": "model", "parts": [{"functionCall": {"name": "a", "args": {}}},
                                       {"functionCall": {"name": "b", "args": {}}}]}  # fmt: skip
    back = function_response_content([FunctionCall("a", {}), FunctionCall("b", {})], [{}, {}])
    _, asst, t1, t2 = to_openai_messages("s", [call, back])
    assert [t1["tool_call_id"], t2["tool_call_id"]] == [c["id"] for c in asst["tool_calls"]]
    assert t1["tool_call_id"] != t2["tool_call_id"]


def test_rate_limit_waits_as_told_and_bad_json_is_retried(no_sleep: list[float]) -> None:
    replies = [
        httpx.Response(429, headers={"retry-after": "4"}, json={"error": {"message": "slow"}}),
        answer(calls=[("t", '{"amount": 5')], finish="tool_calls"),
        answer("ok"),
    ]
    assert provider(lambda r: replies.pop(0)).generate(system="s", contents=USER).text == "ok"
    assert no_sleep[0] == 4


def test_cut_off_answer_and_bad_key_are_errors_not_answers() -> None:
    with pytest.raises(LlmError) as e:
        provider(lambda r: answer("₹1,50", finish="length")).generate(system="s", contents=USER)
    assert e.value.code == "finish_length"
    n = []

    def refused(req: httpx.Request) -> httpx.Response:
        n.append(1)
        return httpx.Response(403, json={"error": {"message": "bad key"}})

    with pytest.raises(LlmError):
        provider(refused).generate(system="s", contents=USER)
    assert len(n) == 1


def test_provider_choice() -> None:
    s = get_settings()

    def pick(**kw: Any) -> Any:
        return configured_provider(s.model_copy(update=kw))

    assert pick() is None
    both = {"sarvam_api_key": "a", "gemini_api_key": "b"}
    assert isinstance(pick(**both), SarvamProvider)
    assert isinstance(pick(gemini_api_key="b"), GeminiProvider)
    assert isinstance(pick(**both, llm_provider="gemini"), GeminiProvider)
    assert pick(gemini_api_key="b", llm_provider="sarvam") is None
    assert usage.estimate_micro_inr("sarvam", "vision", tin=1_000_000) == 13_500_000


def _b64(img: Image.Image, fmt: str, **kw: Any) -> str:
    buf = io.BytesIO()
    img.save(buf, fmt, **kw)
    return base64.b64encode(buf.getvalue()).decode()


def test_bills_become_images_and_every_field_is_asked_for() -> None:
    page = Image.new("RGB", (60, 80), "white")
    two = _b64(page, "PDF", save_all=True, append_images=[page])
    assert [m for m, _ in as_model_images("application/pdf", two)] == ["image/jpeg"] * 2
    [(mime, data)] = as_model_images("image/heic", _b64(page, "HEIF"))
    assert mime == "image/jpeg" and base64.b64decode(data).startswith(b"\xff\xd8\xff")
    long = _b64(page, "PDF", save_all=True, append_images=[page] * MAX_PDF_PAGES)
    with pytest.raises(UnreadableFile):
        as_model_images("application/pdf", long)

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        sch = body["response_format"]["json_schema"]["schema"]
        assert (
            sch["required"] == ["total", "note"] and sch["properties"]["note"]["type"][1] == "null"
        )
        assert body["messages"][1]["content"][0]["image_url"]["url"].startswith("data:image/jpeg")
        return answer('{"total": 5, "note": null}')

    part = {"inlineData": {"mimeType": "application/pdf", "data": two}}
    schema = {"type": "object", "required": ["total"],
              "properties": {"total": {"type": "number"}, "note": {"type": "string"}}}  # fmt: skip
    provider(handler).generate(
        system="s", contents=[{"role": "user", "parts": [part, {"text": "x"}]}], json_schema=schema
    )
    with pytest.raises(LlmError) as e:
        bad = {
            "inlineData": {
                "mimeType": "application/pdf",
                "data": base64.b64encode(b"%PDF").decode(),
            }
        }
        provider(handler).generate(system="s", contents=[{"role": "user", "parts": [bad]}])
    assert e.value.code == "unreadable_file"


# ---------------------------------------------------------------- what the user really said


def draft(
    api: Api, use: Callable[[Any], None], text: str, *calls: dict[str, Any]
) -> dict[str, Any]:
    use(Scripted([[("draft_transaction", c)] for c in calls] + ["ok"]))
    [d] = drafts_of(say(api, convo(api), text))
    return d


def correct(api: Api, use: Callable[[Any], None], first: int, text: str, changes: dict) -> Any:
    """A ready ₹`first` expense, then a correction the model read as `changes`."""
    box: dict[str, str] = {}
    use(Scripted([
        [("draft_transaction", {"kind": "expense", "amount": first, "vendor": "Om Sai Travels"})],
        "ok", lambda _: [("update_draft", {"draft_id": box["id"], "changes": changes})], "ok",
    ]))  # fmt: skip
    cid = convo(api)
    [d] = drafts_of(say(api, cid, f"Om Sai Travels ko {first} rupaye diye"))
    box["id"] = d["id"]
    [d] = drafts_of(say(api, cid, text))
    return d


def codes(d: dict[str, Any]) -> set[str]:
    return {i["code"] for i in d["issues"]}


def test_misread_correction_uses_the_spoken_amount(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    d = correct(api, use_llm, 5000, "नाही, साडेसहा हजार", {"amount": 5500})
    assert d["payload"]["amount_paise"] == 6500 * 100 and "heard_amount" in codes(d)


def test_adding_to_an_amount_is_not_a_misreading(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    d = correct(api, use_llm, 20000, "10 hazaar aur add karo", {"amount": 30000})
    assert d["payload"]["amount_paise"] == 30 * K and "heard_amount" not in codes(d)


def test_an_amount_that_cannot_be_checked_is_flagged(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    d = draft(api, use_llm, "Om Sai Travels ko fortytwoo hazaar diye",
              {"kind": "expense", "amount": 72000, "amount_spoken": "fortytwoo hazaar",
               "vendor": "Om Sai Travels"})  # fmt: skip
    assert "uncertain" in codes(d)


def test_vendor_payment_is_an_expense_unless_called_an_advance(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    claim = {"kind": "payment_out", "as_advance": True, "amount": 50000, "vendor": "Grand Lawns"}
    p = draft(api, use_llm, "Grand Lawns ko 50 hazaar diye", claim)["payload"]
    assert p["kind"] == "expense" and not p["as_advance"]
    for text in ("Grand Lawns ko 50 hazaar advance diya", "ग्रँड लॉन्सला पन्नास हजार ॲडव्हान्स दिला"):
        p = draft(api, use_llm, text, claim)["payload"]
        assert p["kind"] == "payment_out" and p["as_advance"]


def test_payment_against_a_recorded_bill_still_settles_it(api: Api, use_llm: Any) -> None:  # noqa: F811
    ids = seed(api)
    api.txn(kind="expense", amount_paise=1 * LAKH, upfront_paid_paise=0,
            category_id=api.category("Venue"), vendor_id=ids["Grand Lawns"])  # fmt: skip
    p = draft(api, use_llm, "Grand Lawns ko 50 hazaar diye",
              {"kind": "payment_out", "as_advance": True, "amount": 50000,
               "vendor": "Grand Lawns"})["payload"]  # fmt: skip
    assert p["kind"] == "payment_out" and p["allocations"][0]["amount_paise"] == 50 * K


def test_money_paid_to_a_vendor_is_not_recorded_as_received(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    text = "ग्रँड लॉन्सला शर्मा वेडिंगसाठी दोन लाख ॲडव्हान्स दिला"
    good = {"kind": "payment_out", "as_advance": True, "amount": 200000, "vendor": "Grand Lawns"}
    for wrong_client in ("Rahul Sharma", "Grand Lawns"):
        wrong = {"kind": "payment_in", "amount": 200000, "client": wrong_client}
        d = draft(api, use_llm, text, wrong, good)
        assert d["payload"]["kind"] == "payment_out" and d["names"]["vendor"] == "Grand Lawns"


def test_a_model_that_insists_is_not_blocked(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    got = {"kind": "payment_in", "amount": 50000, "client": "Rahul Sharma"}
    d = draft(api, use_llm, "Rahul Sharma ne Grand Lawns ke liye 50 hazaar diye", got, got)
    assert d["payload"]["kind"] == "payment_in"


def test_spoken_day_wins_over_a_future_or_missing_date(api: Api, use_llm: Any) -> None:  # noqa: F811
    seed(api)
    today = today_ist()
    args = {"kind": "expense", "amount": 30000, "vendor": "Grand Lawns"}
    future = {"date": (today + timedelta(days=2)).isoformat(), "date_spoken": "parso"}
    for extra in ({}, future):
        d = draft(api, use_llm, "Parso Grand Lawns ko 30 hazaar diye", {**args, **extra})
        assert d["payload"]["txn_date"] == (today - timedelta(days=2)).isoformat()


def test_amount_words() -> None:
    def rupees(t: str) -> list[float]:
        return [a.paise / 100 for a in find_amounts(t)]

    assert rupees("adtees hazaar") == [38000] and rupees("unnees hazaar paanch sau") == [19500]
    assert rupees("budget dhai lakh, 200 guests") == [250000]
    assert rupees("2 lakh 50 hazaar") == [250000] and rupees("ek lakh pachees hazaar") == [125000]
    assert rupees("fortytwoo hazaar paanch sau") == []  # never the ₹500 left over
    assert has_unread_amount("fortytwoo hazaar") and not has_unread_amount("50 hazaar diye")
