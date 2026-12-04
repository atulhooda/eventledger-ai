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

    auth_mode: Literal["dev", "supabase"] = "dev"
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    supabase_jwt_secret: str = ""
    supabase_storage_bucket: str = "documents"

    sarvam_api_key: str = ""
    sarvam_stt_model: str = "saaras:v4"
    sarvam_tts_model: str = "bulbul:v4-flash"
    sarvam_tts_speaker: str = ""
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
    price_gemini_input_usd_per_1m: str = "0.75"
    price_gemini_output_usd_per_1m: str = "3.75"
    usd_to_inr: str = "88"

    # Receipts and other uploads. "local" is a development store on disk; use
    # "supabase" (private bucket, service-role key) in production.
    storage_backend: Literal["local", "supabase"] = "local"
    storage_dir: str = "var/uploads"

    store_voice_recordings: bool = False  # raw microphone audio is not kept unless enabled
    voice_retention_days: int = 0
    ai_conversation_retention_days: int = 90
    rate_limit_per_minute: int = 120

    timezone: str = "Asia/Kolkata"

    @field_validator("database_url", "test_database_url")
    @classmethod
    def _driver(cls, v: str) -> str:
        # Supabase/Railway hand out postgres:// URLs; force the psycopg3 driver.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix) :]
        return v

    @model_validator(mode="after")
    def _no_dev_auth_in_prod(self) -> "Settings":
        if self.environment == "production" and self.auth_mode == "dev":
            raise ValueError("AUTH_MODE=dev is a development mock and is refused in production")
        if self.environment == "production" and self.storage_backend == "local":
            raise ValueError(
                "STORAGE_BACKEND=local is a development store; use supabase in production"
            )
        return self

    @property
    def llm_configured(self) -> bool:
        return bool(self.gemini_api_key.strip())

    @property
    def speech_configured(self) -> bool:
        return bool(self.sarvam_api_key.strip())

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
