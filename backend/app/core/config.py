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
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
