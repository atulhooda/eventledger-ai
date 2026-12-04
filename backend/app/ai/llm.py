"""LLM providers behind one small interface.

* `GeminiProvider` – Gemini `generateContent` over REST (no SDK): function calling,
  JSON output for receipts, thinking level, timeouts and retries. Model contents are
  replayed verbatim so Gemini 3 thought signatures survive multi-step tool use.
* `OfflineProvider` (app.ai.offline) – a deterministic, rule-based parser used when no
  Gemini key is configured or Gemini is failing. It is labelled as such in the UI.
* tests inject a scripted provider.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from app.core.config import Settings


class LlmError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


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
