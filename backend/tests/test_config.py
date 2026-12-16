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
