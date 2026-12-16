from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import PositiveInt, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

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
    project_key_encryption_key: SecretStr | None = None
    jwt_algorithm: Literal["HS256"] = "HS256"
    access_token_ttl_minutes: PositiveInt = 15
    refresh_token_ttl_days: PositiveInt = 1
    remember_refresh_token_ttl_days: PositiveInt = 30
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    refresh_cookie_secure: bool = True
    refresh_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    refresh_cookie_name: str = "brightcone_refresh"
    auth_rate_limit: str = "10/minute"
    rate_limit_storage_uri: str = "memory://"

    @field_validator("jwt_secret_key")
    @classmethod
    def require_long_jwt_secret(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value().encode("utf-8")) < 32:
            raise ValueError("JWT_SECRET_KEY must contain at least 32 bytes.")
        return value

    @field_validator("project_key_encryption_key")
    @classmethod
    def require_long_project_key_encryption_secret(
        cls,
        value: SecretStr | None,
    ) -> SecretStr | None:
        if value and len(value.get_secret_value().encode("utf-8")) < 32:
            raise ValueError("PROJECT_KEY_ENCRYPTION_KEY must contain at least 32 bytes.")
        return value

    @field_validator("cors_origins")
    @classmethod
    def validate_cors_origins(cls, origins: list[str]) -> list[str]:
        if "*" in origins:
            raise ValueError("CORS_ORIGINS must not include a wildcard.")
        return [origin.strip().rstrip("/") for origin in origins]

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
            if not self.refresh_cookie_secure:
                raise ValueError("Production refresh cookies must use Secure.")
            if self.rate_limit_storage_uri.startswith("memory://"):
                raise ValueError("Production rate limiting requires shared storage.")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
