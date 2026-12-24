from functools import lru_cache
import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import PositiveInt, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_env: Literal["development", "test", "production"] = "development"
    database_url: str
    jwt_secret_key: SecretStr
    jwt_algorithm: Literal["HS256"] = "HS256"
    access_token_ttl_minutes: PositiveInt = 15
    refresh_token_ttl_days: PositiveInt = 1
    remember_refresh_token_ttl_days: PositiveInt = 30
    cors_origins: Annotated[list[str], NoDecode] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://session-replay-5g.vercel.app",
        "https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app",
    ]
    refresh_cookie_secure: bool = True
    refresh_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    refresh_cookie_name: str = "brightcone_refresh"
    auth_rate_limit: str = "10/minute"
    ingest_rate_limit: str = "120/minute"
    rate_limit_storage_uri: str = "memory://"
    trust_proxy_headers: bool = False
    db_pool_size: PositiveInt = 10
    db_max_overflow: int = 20
    db_pool_recycle_seconds: PositiveInt = 1800

    @field_validator("jwt_secret_key")
    @classmethod
    def require_long_jwt_secret(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value().encode("utf-8")) < 32:
            raise ValueError("JWT_SECRET_KEY must contain at least 32 bytes.")
        return value

    @field_validator("cors_origins", mode="before")
    @classmethod
    def validate_cors_origins(cls, origins: str | list[str]) -> list[str]:
        if isinstance(origins, str):
            trimmed = origins.strip()
            if not trimmed:
                parsed: list[str] = []
            elif trimmed.startswith("["):
                loaded = json.loads(trimmed)
                if not isinstance(loaded, list):
                    raise ValueError("CORS_ORIGINS JSON must be an array of origins.")
                parsed = [str(item) for item in loaded]
            else:
                parsed = [item for item in trimmed.split(",") if item.strip()]
        else:
            parsed = list(origins)
        normalized = [origin.strip().rstrip("/") for origin in parsed if origin.strip()]
        if "*" in normalized:
            raise ValueError("CORS_ORIGINS must not include a wildcard.")
        return normalized

    @model_validator(mode="after")
    def validate_production_settings(self) -> "Settings":
        if self.app_env != "test" and not self.database_url.startswith(
            "postgresql+psycopg://"
        ):
            raise ValueError(
                "Non-test DATABASE_URL must use PostgreSQL with psycopg."
            )
        if self.refresh_cookie_samesite == "none" and not self.refresh_cookie_secure:
            raise ValueError("SameSite=None refresh cookies require Secure.")
        if self.app_env == "production":
            if "trust_proxy_headers" not in self.model_fields_set:
                self.trust_proxy_headers = True
            if (
                "refresh_cookie_samesite" not in self.model_fields_set
                and self.refresh_cookie_secure
            ):
                self.refresh_cookie_samesite = "none"
            if not self.refresh_cookie_secure:
                raise ValueError("Production refresh cookies must use Secure.")
            if self.rate_limit_storage_uri.startswith("memory://"):
                raise ValueError("Production rate limiting requires shared storage.")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
