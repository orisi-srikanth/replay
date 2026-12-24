import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_non_test_environments_require_postgresql() -> None:
    with pytest.raises(
        ValidationError,
        match="Non-test DATABASE_URL must use PostgreSQL with psycopg.",
    ):
        Settings(
            app_env="development",
            database_url="sqlite+pysqlite://",
            jwt_secret_key="test-only-signing-key-with-at-least-32-bytes",
        )


def test_cors_origins_include_vercel_and_parse_env_formats(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", "sqlite+pysqlite://")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-only-signing-key-with-at-least-32-bytes")
    monkeypatch.delenv("CORS_ORIGINS", raising=False)

    default_settings = Settings(_env_file=None)
    assert "https://session-replay-5g.vercel.app" in default_settings.cors_origins
    assert (
        "https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app"
        in default_settings.cors_origins
    )
    assert "http://localhost:5173" in default_settings.cors_origins

    monkeypatch.setenv(
        "CORS_ORIGINS",
        "https://session-replay-5g.vercel.app, https://brightcone.ai/",
    )
    csv_settings = Settings(_env_file=None)
    assert csv_settings.cors_origins == [
        "https://session-replay-5g.vercel.app",
        "https://brightcone.ai",
    ]

    monkeypatch.setenv("CORS_ORIGINS", '["https://session-replay-5g.vercel.app"]')
    json_settings = Settings(_env_file=None)
    assert json_settings.cors_origins == ["https://session-replay-5g.vercel.app"]

    monkeypatch.setenv("CORS_ORIGINS", "*")
    with pytest.raises(ValidationError, match="wildcard"):
        Settings(_env_file=None)


def test_production_defaults_samesite_none_for_cross_site_cookies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://user:pass@localhost:5432/db")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-only-signing-key-with-at-least-32-bytes")
    monkeypatch.setenv("RATE_LIMIT_STORAGE_URI", "redis://localhost:6379/0")
    monkeypatch.delenv("REFRESH_COOKIE_SAMESITE", raising=False)
    monkeypatch.delenv("REFRESH_COOKIE_SECURE", raising=False)

    prod_settings = Settings(_env_file=None)
    assert prod_settings.refresh_cookie_secure is True
    assert prod_settings.refresh_cookie_samesite == "none"

    monkeypatch.setenv("REFRESH_COOKIE_SAMESITE", "lax")
    explicit_settings = Settings(_env_file=None)
    assert explicit_settings.refresh_cookie_samesite == "lax"
