import os

import pytest
from fastapi.testclient import TestClient

os.environ["APP_ENV"] = "test"
os.environ["DATABASE_URL"] = "sqlite+pysqlite://"
os.environ["JWT_SECRET_KEY"] = "test-only-signing-key-with-at-least-32-bytes"
os.environ["REFRESH_COOKIE_SECURE"] = "false"
os.environ["CORS_ORIGINS"] = (
    '["http://localhost:5173","http://127.0.0.1:5173",'
    '"https://session-replay-5g.vercel.app",'
    '"https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app"]'
)
os.environ["AUTH_RATE_LIMIT"] = "100/minute"
os.environ["RATE_LIMIT_STORAGE_URI"] = "memory://"

from app.core.database import Base, engine  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture
def database():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def client(database):
    with TestClient(app) as test_client:
        yield test_client
