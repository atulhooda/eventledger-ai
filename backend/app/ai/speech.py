"""Sarvam speech: Saaras speech-to-text and Bulbul text-to-speech over REST.

Verified against docs.sarvam.ai (2026-12-04):
  STT  POST {base}/speech-to-text  multipart  file, model, mode, language_code[, keyterms]
       header api-subscription-key; ≤30 s per request → longer WAV is split here.
  TTS  POST {base}/text-to-speech  JSON  text (≤2500), language_code, model, speaker,
       output_audio_codec → {"audios": [base64…]}.
Raw audio is processed in memory and not stored unless STORE_VOICE_RECORDINGS is on.
"""

from __future__ import annotations

import base64
import io
import json
import re
import time
import wave
from array import array
from dataclasses import dataclass

import httpx

from app.core.config import Settings

LANG_CODE = {"en": "en-IN", "hi": "hi-IN", "mr": "mr-IN"}
SYNC_LIMIT_S = 28  # stay under Sarvam's 30 s REST limit
TTS_LIMIT = 2400


class SpeechError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class SttResult:
    transcript: str
    language_code: str | None
    audio_ms: int
    latency_ms: int
    request_ids: list[str]


@dataclass
class TtsResult:
    audio: bytes
    content_type: str
    chars: int
    latency_ms: int


def wav_duration_ms(data: bytes) -> int | None:
    try:
        with wave.open(io.BytesIO(data)) as w:
            return int(w.getnframes() * 1000 / w.getframerate())
    except (wave.Error, EOFError):
        return None


def split_wav(data: bytes, max_s: int = SYNC_LIMIT_S) -> list[bytes]:
    """Cut a 16-bit PCM WAV into ≤max_s pieces, preferring the quietest moment to cut."""
    with wave.open(io.BytesIO(data)) as w:
        rate, width, ch = w.getframerate(), w.getsampwidth(), w.getnchannels()
        frames = w.readframes(w.getnframes())
    if width != 2:
        raise SpeechError("format", "Only 16-bit WAV can be split")
    samples = array("h")
    samples.frombytes(frames)
    per_s = rate * ch
    total = len(samples)
    if total <= max_s * per_s:
        return [data]
    out: list[bytes] = []
    start = 0
    win = max(1, per_s // 10)  # 100 ms windows
    while start < total:
        end = min(total, start + max_s * per_s)
        if end < total:
            lo = start + int((max_s - 8) * per_s)
            best, best_e = end, None
            for pos in range(lo, end - win, win):
                e = sum(abs(x) for x in samples[pos : pos + win : 8])
                if best_e is None or e < best_e:
                    best, best_e = pos + win // 2, e
            end = best
        buf = io.BytesIO()
        with wave.open(buf, "wb") as o:
            o.setnchannels(ch)
            o.setsampwidth(2)
            o.setframerate(rate)
            o.writeframes(samples[start:end].tobytes())
        out.append(buf.getvalue())
        start = end
    return out


def tts_language(text: str, preferred: str | None) -> str:
    dev = sum(1 for c in text if "ऀ" <= c <= "ॿ")
    if dev >= max(3, len(text) * 0.2):
        return "mr-IN" if preferred == "mr" else "hi-IN"
    return "en-IN"


def trim_for_tts(text: str, limit: int = TTS_LIMIT) -> str:
    text = re.sub(r"[*_#`•]+", "", text).strip()
    if len(text) <= limit:
        return text
    cut = text[:limit]
    m = max(cut.rfind(x) for x in (".", "।", "?", "!", "\n"))
    return cut[: m + 1] if m > limit // 2 else cut


class SarvamClient:
    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        self.s = settings
        self.client = client or httpx.Client(timeout=settings.ai_http_timeout_s)

    def _headers(self) -> dict[str, str]:
        if not self.s.speech_configured:
            raise SpeechError("not_configured", "SARVAM_API_KEY is not set")
        return {"api-subscription-key": self.s.sarvam_api_key}

    def _send(self, fn: str, **kw: object) -> httpx.Response:
        attempts = max(1, self.s.ai_http_retries + 1)
        last: SpeechError | None = None
        for i in range(attempts):
            try:
                r = self.client.post(
                    f"{self.s.sarvam_base_url}/{fn}",
                    headers=self._headers(),
                    **kw,  # type: ignore[arg-type]
                )
            except httpx.TimeoutException:
                last = SpeechError("timeout", "The speech service took too long")
            except httpx.HTTPError as e:
                last = SpeechError(
                    "network", f"Could not reach the speech service ({type(e).__name__})"
                )
            else:
                if r.status_code == 200:
                    return r
                try:
                    msg = r.json().get("error", {}).get("message") or r.text
                except ValueError:
                    msg = r.text
                last = SpeechError(f"http_{r.status_code}", str(msg)[:300])
                if r.status_code not in (429, 500, 502, 503, 504):
                    raise last
            if i + 1 < attempts:
                time.sleep(0.5 * (2**i))
        assert last is not None
        raise last

    def stt(
        self,
        audio: bytes,
        content_type: str,
        language: str | None = None,
        keyterms: list[str] | None = None,
    ) -> SttResult:
        t0 = time.monotonic()
        ctype = (content_type or "audio/wav").split(";")[0]
        is_wav = ctype in ("audio/wav", "audio/x-wav", "audio/wave") or audio[:4] == b"RIFF"
        duration = wav_duration_ms(audio) if is_wav else None
        if duration is not None and duration > SYNC_LIMIT_S * 1000:
            pieces = split_wav(audio)
        else:
            pieces = [audio]
        data: dict[str, str] = {
            "model": self.s.sarvam_stt_model,
            "mode": self.s.sarvam_stt_mode,
            "language_code": LANG_CODE.get(language or "", "unknown"),
        }
        if keyterms and self.s.sarvam_stt_model.startswith("saaras:v4"):
            data["keyterms"] = json.dumps([k[:64] for k in keyterms[:50]], ensure_ascii=False)
        texts, ids = [], []
        lang: str | None = None
        for n, piece in enumerate(pieces):
            fname = f"audio_{n}.wav" if is_wav else "audio"
            r = self._send(
                "speech-to-text",
                files={"file": (fname, piece, "audio/wav" if is_wav else ctype)},
                data=data,
            )
            body = r.json()
            texts.append((body.get("transcript") or "").strip())
            ids.append(str(body.get("request_id") or ""))
            lang = lang or body.get("language_code")
        return SttResult(
            transcript=" ".join(t for t in texts if t),
            language_code=lang,
            audio_ms=duration or 0,
            latency_ms=int((time.monotonic() - t0) * 1000),
            request_ids=ids,
        )

    def tts(self, text: str, language_code: str) -> TtsResult:
        t0 = time.monotonic()
        text = trim_for_tts(text)
        if not text:
            raise SpeechError("empty", "Nothing to speak")
        body: dict[str, object] = {
            "text": text,
            "language_code": language_code,
            "model": self.s.sarvam_tts_model,
            "output_audio_codec": "mp3",
        }
        if self.s.sarvam_tts_speaker:
            body["speaker"] = self.s.sarvam_tts_speaker
        r = self._send("text-to-speech", json=body)
        audios = r.json().get("audios") or []
        if not audios:
            raise SpeechError("empty", "The speech service returned no audio")
        audio = b"".join(base64.b64decode(a) for a in audios)
        return TtsResult(
            audio=audio,
            content_type="audio/mpeg",
            chars=len(text),
            latency_ms=int((time.monotonic() - t0) * 1000),
        )
