import ipaddress
import uuid
from functools import lru_cache
from typing import Literal

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "Engageo"
    environment: Literal["development", "test", "production"] = "development"
    database_url: str = "postgresql+psycopg://localhost:5433/eventledger_dev"
    test_database_url: str = "postgresql+psycopg://localhost:5433/eventledger_test"
    cors_origins: str = "http://localhost:3000"

    auth_mode: Literal["dev", "supabase", "password"] = "dev"
    # AUTH_MODE=password: one ID/password from the environment signs in as LOGIN_USER_ID.
    # Sessions are HS256 tokens signed with AUTH_SECRET (32+ random characters).
    login_username: str = ""
    login_password: str = ""
    login_user_id: str = ""
    auth_secret: str = ""
    auth_session_hours: int = 168
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    supabase_jwt_secret: str = ""
    supabase_storage_bucket: str = "documents"

    sarvam_api_key: str = ""
    sarvam_stt_model: str = "saaras:v4"
    sarvam_tts_model: str = "bulbul:v4-flash"
    sarvam_tts_speaker: str = ""
    # Which model answers: auto = Sarvam when SARVAM_API_KEY is set, else Gemini, else basic mode.
    llm_provider: Literal["auto", "sarvam", "gemini"] = "auto"
    sarvam_llm_model: str = "glm5.3-flash"
    sarvam_vision_model: str = ""  # receipts; empty = SARVAM_LLM_MODEL
    sarvam_llm_reasoning_effort: Literal["", "low", "high", "max"] = "low"  # always reasons
    sarvam_llm_max_tokens: int = 4000
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"

    # --- AI (Phase 2). Keys stay server-side; the frontend never sees them. ---
    sarvam_base_url: str = "https://api.sarvam.ai"
    sarvam_stt_mode: str = "transcribe"  # transcribe | codemix | verbatim | translit | translate
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta"
    gemini_thinking_level: str = "LOW"  # LOW | MEDIUM | HIGH (3.8 Flash has no MINIMAL)
    gemini_vision_model: str = ""  # receipts; empty = GEMINI_MODEL
    ai_http_timeout_s: float = 30.0
    ai_http_retries: int = 2
    ai_max_tool_rounds: int = 6
    ai_history_turns: int = 8  # older turns are folded into a short summary
    ai_rate_limit_per_minute: int = 20  # per user, AI endpoints only
    ai_max_audio_seconds: int = 300  # longer recordings are refused
    ai_max_upload_mb: int = 15

    # Provider pricing for the usage dashboard (configurable, never hardcoded in code).
    price_sarvam_stt_inr_per_min: str = "0.49"
    price_sarvam_tts_inr_per_1k_chars: str = "2.00"
    price_sarvam_llm_input_inr_per_1m: str = "13.5"
    price_sarvam_llm_output_inr_per_1m: str = "45"
    price_gemini_input_usd_per_1m: str = "1.50"
    price_gemini_output_usd_per_1m: str = "7.50"
    usd_to_inr: str = "88"

    # Receipts and other uploads. "local" is a development store on disk; use
    # "supabase" (private bucket, service-role key) in production.
    storage_backend: Literal["local", "supabase"] = "local"
    storage_dir: str = "var/uploads"

    store_voice_recordings: bool = False  # raw microphone audio is not kept unless enabled
    voice_retention_days: int = 0
    ai_conversation_retention_days: int = 90
    rate_limit_per_minute: int = 120
    # Requests that carry an Authorization header are limited per token (above) and also share
    # this per-client-IP ceiling, so a stream of made-up tokens from one address is still capped.
    rate_limit_per_ip_per_minute: int = 600
    # How the client IP used by the rate limits and the login lockout is found (never used to
    # authorize anything). auto = railway when Railway's own variables are present, else direct.
    client_ip_source: Literal["auto", "direct", "railway"] = "auto"
    # Comma-separated CIDRs that replace the built-in list of Cloudflare's published ranges.
    cloudflare_ip_ranges: str = ""

    # The exported web app (frontend/out). When set, this process also serves it, on the same
    # origin as the API. Empty = API only, as before (local dev runs `pnpm dev` separately).
    static_dir: str = ""

    timezone: str = "Asia/Kolkata"

    @field_validator("database_url", "test_database_url")
    @classmethod
    def _driver(cls, v: str) -> str:
        # Supabase/Railway hand out postgres:// URLs; force the psycopg3 driver.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix) :]
        return v

    @field_validator("cloudflare_ip_ranges")
    @classmethod
    def _cidrs(cls, v: str) -> str:
        if not v.strip():
            return ""
        parts = [p.strip() for p in v.split(",") if p.strip()]
        if not parts:
            raise ValueError("CLOUDFLARE_IP_RANGES lists no ranges; leave it empty for the default")
        for p in parts:
            try:
                ipaddress.ip_network(p, strict=False)
            except ValueError as e:
                raise ValueError(
                    f"CLOUDFLARE_IP_RANGES has an entry that is not a CIDR range: {p!r}"
                ) from e
        return ",".join(parts)

    @model_validator(mode="after")
    def _no_dev_auth_in_prod(self) -> "Settings":
        if self.environment == "production" and self.auth_mode == "dev":
            raise ValueError("AUTH_MODE=dev is a development mock and is refused in production")
        if self.auth_mode == "password":
            missing = [
                n
                for n in ("login_username", "login_password", "login_user_id", "auth_secret")
                if not getattr(self, n).strip()
            ]
            if missing:
                names = ", ".join(m.upper() for m in missing)
                raise ValueError(f"AUTH_MODE=password needs {names}")
            if len(self.auth_secret) < 32:
                raise ValueError("AUTH_SECRET must be at least 32 characters")
            try:
                uuid.UUID(self.login_user_id)
            except ValueError as e:
                raise ValueError("LOGIN_USER_ID must be a user UUID") from e
        if self.environment == "production" and self.storage_backend == "local":
            raise ValueError(
                "STORAGE_BACKEND=local is a development store; use supabase in production"
            )
        return self

    @property
    def llm_provider_name(self) -> Literal["sarvam", "gemini", "offline"]:
        if self.llm_provider != "gemini" and self.sarvam_api_key.strip():
            return "sarvam"
        if self.llm_provider != "sarvam" and self.gemini_api_key.strip():
            return "gemini"
        return "offline"

    @property
    def llm_configured(self) -> bool:
        return self.llm_provider_name != "offline"

    @property
    def llm_model(self) -> str:
        return {
            "sarvam": self.sarvam_llm_model,
            "gemini": self.gemini_model,
            "offline": "rules-v1",
        }[self.llm_provider_name]

    @property
    def llm_vision_model(self) -> str:
        return {
            "sarvam": self.sarvam_vision_model,
            "gemini": self.gemini_vision_model,
            "offline": "",
        }[self.llm_provider_name]

    @property
    def speech_configured(self) -> bool:
        return bool(self.sarvam_api_key.strip())

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
