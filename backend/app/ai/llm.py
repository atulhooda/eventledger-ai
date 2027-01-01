"""LLM providers behind one small interface.

* `GeminiProvider` – Gemini `generateContent` over REST (no SDK): function calling,
  JSON output for receipts, thinking level, timeouts and retries. Model contents are
  replayed verbatim so Gemini 3 thought signatures survive multi-step tool use.
* `SarvamProvider` – open-weight chat models (GLM-5.3 Flash) on Sarvam's OpenAI-compatible
  API. Contents stay in the Gemini shape everywhere else (that is what conversations store)
  and are translated at this boundary only.
* `OfflineProvider` (app.ai.offline) – a deterministic, rule-based parser used when no
  AI key is configured or the model is failing. It is labelled as such in the UI.
* tests inject a scripted provider.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from app.ai.media import UnreadableFile, as_model_images
from app.core.config import Settings


class LlmError(Exception):
    def __init__(
        self, code: str, message: str, retryable: bool = False, retry_after: float | None = None
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.retry_after = retry_after


@dataclass
class FunctionCall:
    name: str
    args: dict[str, Any]
    id: str | None = None


@dataclass
class LlmResult:
    content: dict[str, Any]  # the model's Content object, verbatim
    calls: list[FunctionCall] = field(default_factory=list)
    text: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0
    model: str = ""


class Provider(Protocol):
    name: str
    model: str

    def generate(
        self,
        *,
        system: str,
        contents: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        json_schema: dict[str, Any] | None = None,
        model: str | None = None,
    ) -> LlmResult: ...


def _sleep(seconds: float) -> None:  # patched in tests
    time.sleep(seconds)


class GeminiProvider:
    name = "gemini"

    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        self.s = settings
        self.model = settings.gemini_model
        self.client = client or httpx.Client(timeout=settings.ai_http_timeout_s)

    def _post(self, model: str, body: dict[str, Any]) -> dict[str, Any]:
        url = f"{self.s.gemini_base_url}/models/{model}:generateContent"
        headers = {"x-goog-api-key": self.s.gemini_api_key, "Content-Type": "application/json"}
        attempts = max(1, self.s.ai_http_retries + 1)
        last: LlmError | None = None
        for i in range(attempts):
            try:
                r = self.client.post(url, json=body, headers=headers)
            except httpx.TimeoutException:
                last = LlmError("timeout", "The AI service took too long to answer", True)
            except httpx.HTTPError as e:
                last = LlmError(
                    "network", f"Could not reach the AI service ({type(e).__name__})", True
                )
            else:
                if r.status_code == 200:
                    return r.json()
                msg = _error_message(r)
                retryable = r.status_code in (429, 500, 502, 503, 504)
                last = LlmError(f"http_{r.status_code}", msg, retryable)
                if not retryable:
                    raise last
            if i + 1 < attempts:
                _sleep(0.6 * (2**i))
        assert last is not None
        raise last

    def generate(
        self,
        *,
        system: str,
        contents: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        json_schema: dict[str, Any] | None = None,
        model: str | None = None,
    ) -> LlmResult:
        if not self.s.llm_configured:
            raise LlmError("not_configured", "GEMINI_API_KEY is not set")
        model = model or self.model
        gen: dict[str, Any] = {}
        if self.s.gemini_thinking_level:
            gen["thinkingConfig"] = {"thinkingLevel": self.s.gemini_thinking_level.upper()}
        if json_schema is not None:
            gen["responseMimeType"] = "application/json"
            gen["responseJsonSchema"] = json_schema
        body: dict[str, Any] = {
            "contents": contents,
            "systemInstruction": {"parts": [{"text": system}]},
        }
        if gen:
            body["generationConfig"] = gen
        if tools:
            body["tools"] = [{"functionDeclarations": tools}]
            body["toolConfig"] = {"functionCallingConfig": {"mode": "AUTO"}}
        t0 = time.monotonic()
        try:
            data = self._post(model, body)
        except LlmError as e:
            # Degrade gracefully if this model/version rejects an optional field.
            if (
                e.code == "http_400"
                and "thinking" in e.message.lower()
                and "generationConfig" in body
            ):
                body["generationConfig"].pop("thinkingConfig", None)
                data = self._post(model, body)
            elif e.code == "http_400" and "responsejsonschema" in e.message.lower():
                body["generationConfig"]["responseSchema"] = body["generationConfig"].pop(
                    "responseJsonSchema"
                )
                data = self._post(model, body)
            else:
                raise
        latency = int((time.monotonic() - t0) * 1000)
        return parse_response(data, latency, model)


def _error_message(r: httpx.Response) -> str:
    try:
        err = r.json().get("error", {})
        return str(err.get("message") or r.text)[:300]
    except ValueError:
        return r.text[:300]


def _retry_after(r: httpx.Response) -> float | None:
    try:
        return max(0.0, float(r.headers["retry-after"]))
    except (KeyError, ValueError):
        return None


def parse_response(data: dict[str, Any], latency_ms: int, model: str) -> LlmResult:
    usage = data.get("usageMetadata") or {}
    cands = data.get("candidates") or []
    if not cands:
        reason = (data.get("promptFeedback") or {}).get("blockReason")
        raise LlmError("blocked" if reason else "empty", f"No answer from the model ({reason})")
    cand = cands[0]
    content = cand.get("content") or {"role": "model", "parts": []}
    content.setdefault("role", "model")
    parts = content.get("parts") or []
    calls = [
        FunctionCall(
            name=p["functionCall"].get("name", ""),
            args=p["functionCall"].get("args") or {},
            id=p["functionCall"].get("id"),
        )
        for p in parts
        if "functionCall" in p
    ]
    text = "".join(p.get("text", "") for p in parts if "text" in p and not p.get("thought"))
    if not calls and not text and cand.get("finishReason") not in (None, "STOP"):
        raise LlmError("finish_" + str(cand.get("finishReason")).lower(), "The model stopped early")
    return LlmResult(
        content=content,
        calls=calls,
        text=text.strip(),
        input_tokens=int(usage.get("promptTokenCount") or 0)
        + int(usage.get("toolUsePromptTokenCount") or 0),
        output_tokens=int(usage.get("candidatesTokenCount") or 0)
        + int(usage.get("thoughtsTokenCount") or 0),
        latency_ms=latency_ms,
        model=str(data.get("modelVersion") or model),
    )


def function_response_content(
    calls: list[FunctionCall], results: list[dict[str, Any]]
) -> dict[str, Any]:
    """One user-role Content answering every call of a model turn (ids echoed back)."""
    parts = []
    for c, r in zip(calls, results, strict=True):
        fr: dict[str, Any] = {"name": c.name, "response": r}
        if c.id:
            fr["id"] = c.id
        parts.append({"functionResponse": fr})
    return {"role": "user", "parts": parts}


# ---------------------------------------------------------------- Sarvam (open-weight models)


def to_openai_messages(system: str, contents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Gemini-shaped contents → OpenAI chat messages.

    Tool results are matched to calls by id, or by order for turns Gemini stored without ids.
    """
    out: list[dict[str, Any]] = [{"role": "system", "content": system}]
    open_ids: list[str] = []
    n = 0
    for c in contents:
        parts = c.get("parts") or []
        text = "".join(str(p["text"]) for p in parts if p.get("text") and not p.get("thought"))
        if c.get("role") == "model":
            calls = []
            for p in parts:
                if "functionCall" not in p:
                    continue
                fc = p["functionCall"]
                n += 1
                cid = fc.get("id") or f"call_{n}"
                calls.append(
                    {
                        "id": cid,
                        "type": "function",
                        "function": {
                            "name": fc.get("name", ""),
                            "arguments": json.dumps(fc.get("args") or {}, ensure_ascii=False),
                        },
                    }
                )
            open_ids = [str(x["id"]) for x in calls]
            msg: dict[str, Any] = {"role": "assistant", "content": text}
            if calls:
                msg["tool_calls"] = calls
            if text or calls:
                out.append(msg)
            continue
        media: list[dict[str, Any]] = []
        for p in parts:
            if "functionResponse" in p:
                fr = p["functionResponse"]
                cid = fr.get("id") or (open_ids[0] if open_ids else "")
                if cid in open_ids:
                    open_ids.remove(cid)
                out.append(
                    {
                        "role": "tool",
                        "tool_call_id": cid,
                        "content": json.dumps(fr.get("response"), ensure_ascii=False, default=str),
                    }
                )
            elif "inlineData" in p:
                d = p["inlineData"]
                media += [
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}}
                    for mime, b64 in as_model_images(d["mimeType"], d["data"])
                ]
        if media:
            out.append({"role": "user", "content": [*media, {"type": "text", "text": text}]})
        elif text:
            out.append({"role": "user", "content": text})
    return out


def to_json_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Gemini's OpenAPI-style declaration (type: "STRING", nullable) → plain JSON Schema."""
    out = {k: v for k, v in schema.items() if k != "nullable"}
    t = out.get("type")
    if isinstance(t, str):
        out["type"] = [t.lower(), "null"] if schema.get("nullable") else t.lower()
        if schema.get("nullable") and "enum" in out:
            out["enum"] = [*out["enum"], None]
    if "properties" in out:
        out["properties"] = {k: to_json_schema(v) for k, v in out["properties"].items()}
    if "items" in out:
        out["items"] = to_json_schema(out["items"])
    return out


def every_field_required(schema: dict[str, Any]) -> dict[str, Any]:
    """GLM leaves optional fields out of its JSON, a bill's total included (measured
    2027-01-01 with evals/receipts.py), so ask for all of them, with null when absent."""
    out = dict(schema)
    if "properties" in out:
        needed = set(out.get("required", []))
        props = {k: every_field_required(v) for k, v in out["properties"].items()}
        for k, v in props.items():
            if k not in needed and isinstance(v.get("type"), str):
                props[k] = {**v, "type": [v["type"], "null"]}
        out["properties"], out["required"] = props, list(props)
    if "items" in out:
        out["items"] = every_field_required(out["items"])
    return out


def _openai_tool(decl: dict[str, Any]) -> dict[str, Any]:
    params = decl.get("parameters") or {"type": "OBJECT", "properties": {}}
    return {"type": "function", "function": {**decl, "parameters": to_json_schema(params)}}


def parse_chat_completion(data: dict[str, Any], latency_ms: int, model: str) -> LlmResult:
    choices = data.get("choices") or []
    if not choices:
        raise LlmError("empty", "No answer from the model", True)
    finish = choices[0].get("finish_reason")
    # A cut-off answer can carry half an amount or half a tool call: never use it.
    if finish not in (None, "stop", "tool_calls"):
        raise LlmError(f"finish_{finish}", "The model stopped early")
    msg = choices[0].get("message") or {}
    text = str(msg.get("content") or "").strip()
    calls = []
    for c in msg.get("tool_calls") or []:
        fn = c.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except ValueError as e:
            raise LlmError("bad_tool_args", "The model sent an unreadable tool call", True) from e
        if not isinstance(args, dict):
            raise LlmError("bad_tool_args", "The model sent an unreadable tool call", True)
        calls.append(FunctionCall(name=str(fn.get("name") or ""), args=args, id=c.get("id")))
    parts: list[dict[str, Any]] = [{"text": text}] if text else []
    parts += [{"functionCall": {"id": c.id, "name": c.name, "args": c.args}} for c in calls]
    usage = data.get("usage") or {}
    return LlmResult(
        content={"role": "model", "parts": parts},
        calls=calls,
        text=text,
        input_tokens=int(usage.get("prompt_tokens") or 0),
        output_tokens=int(usage.get("completion_tokens") or 0),  # includes reasoning
        latency_ms=latency_ms,
        model=str(data.get("model") or model),
    )


class SarvamProvider:
    """Model facts: https://docs.sarvam.ai/api/token-factory/models/glm-5-3-flash"""

    name = "sarvam"

    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        self.s = settings
        self.model = settings.sarvam_llm_model
        self.client = client or httpx.Client(timeout=settings.ai_http_timeout_s)

    def generate(
        self,
        *,
        system: str,
        contents: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        json_schema: dict[str, Any] | None = None,
        model: str | None = None,
    ) -> LlmResult:
        if not self.s.sarvam_api_key.strip():
            raise LlmError("not_configured", "SARVAM_API_KEY is not set")
        model = model or self.model
        try:
            messages = to_openai_messages(system, contents)
        except UnreadableFile as e:
            raise LlmError("unreadable_file", str(e)) from e
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            # Reasoning shares this budget, and without it output is uncapped (model page,
            # "Known limitations").
            "max_tokens": self.s.sarvam_llm_max_tokens,
        }
        if self.s.sarvam_llm_reasoning_effort:
            body["reasoning_effort"] = self.s.sarvam_llm_reasoning_effort
        if tools:
            body["tools"] = [_openai_tool(t) for t in tools]
        if json_schema is not None:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "result", "schema": every_field_required(json_schema)},
            }
        t0 = time.monotonic()
        attempts = max(1, self.s.ai_http_retries + 1)
        for i in range(attempts):
            try:
                data = self._post(body)
                return parse_chat_completion(data, int((time.monotonic() - t0) * 1000), model)
            except LlmError as e:
                if not e.retryable or i + 1 == attempts:
                    raise
                wait = 0.6 * (2**i)
                if e.code == "http_429":
                    # Account-wide and refilled steadily (50/min on pay as you go), so a quick
                    # retry only fails again: docs.sarvam.ai/api/getting-started/ratelimits
                    wait = min(e.retry_after or 2.5 * (2**i), 10.0)
            _sleep(wait)
        raise AssertionError("unreachable")

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        try:
            r = self.client.post(
                f"{self.s.sarvam_base_url.rstrip('/')}/v2/chat/completions",
                json=body,
                headers={"api-subscription-key": self.s.sarvam_api_key.strip()},
            )
        except httpx.TimeoutException as e:
            raise LlmError("timeout", "The AI service took too long to answer", True) from e
        except httpx.HTTPError as e:
            raise LlmError(
                "network", f"Could not reach the AI service ({type(e).__name__})", True
            ) from e
        if r.status_code != 200:
            raise LlmError(
                f"http_{r.status_code}",
                _error_message(r),
                r.status_code in (429, 500, 502, 503, 504),
                _retry_after(r),
            )
        try:
            return r.json()
        except ValueError as e:
            raise LlmError("bad_response", "The AI service sent an unreadable answer", True) from e


def configured_provider(settings: Settings) -> Provider | None:
    """The one place that picks the model provider, for chat and for receipts."""
    name = settings.llm_provider_name
    if name == "sarvam":
        return SarvamProvider(settings)
    if name == "gemini":
        return GeminiProvider(settings)
    return None
