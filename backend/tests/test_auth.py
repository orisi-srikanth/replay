from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.models.refresh_token import RefreshToken
from app.models.user import User

PASSWORD = "correct-horse-battery"


def create_account(client: TestClient, email: str = "taylor@example.com") -> dict:
    response = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "  Taylor   Morgan ",
            "email": email,
            "password": PASSWORD,
        },
    )
    assert response.status_code == 201
    return response.json()


def login(client: TestClient, email: str = "taylor@example.com") -> dict:
    response = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": PASSWORD},
    )
    assert response.status_code == 200
    return response.json()


def test_signup_normalizes_user_and_never_returns_password_hash(client: TestClient) -> None:
    user = create_account(client, "  TAYLOR@example.com ")

    assert user["email"] == "taylor@example.com"
    assert user["full_name"] == "Taylor Morgan"
    assert "password" not in user
    assert "password_hash" not in user
    with SessionLocal() as db:
        stored_user = db.scalar(select(User).where(User.email == user["email"]))
    assert stored_user is not None
    assert stored_user.password_hash.startswith("$argon2id$")
    assert stored_user.password_hash != PASSWORD


def test_duplicate_email_is_rejected(client: TestClient) -> None:
    create_account(client)

    response = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Another User",
            "email": "TAYLOR@example.com",
            "password": PASSWORD,
        },
    )

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "email_in_use"


def test_invalid_signup_does_not_echo_password(client: TestClient) -> None:
    submitted_password = "too-short"
    response = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Taylor Morgan",
            "email": "taylor@example.com",
            "password": submitted_password,
        },
    )

    assert response.status_code == 422
    assert submitted_password not in response.text


def test_login_rejects_bad_password_and_protects_profile(client: TestClient) -> None:
    create_account(client)

    invalid_login = client.post(
        "/api/v1/auth/login",
        json={"email": "taylor@example.com", "password": "incorrect-password"},
    )
    assert invalid_login.status_code == 401

    anonymous_profile = client.get("/api/v1/auth/me")
    assert anonymous_profile.status_code == 401

    credentials = login(client)
    headers = {"Authorization": f"Bearer {credentials['access_token']}"}
    profile = client.get("/api/v1/auth/me", headers=headers)
    user_profile = client.get("/api/v1/users/me", headers=headers)

    assert profile.status_code == 200
    assert user_profile.status_code == 200
    assert profile.json()["email"] == "taylor@example.com"
    assert profile.json()["id"] == credentials["user"]["id"]
    assert get_settings().jwt_secret_key.get_secret_value() not in credentials["access_token"]


def test_login_refresh_cookie_security_attributes(client: TestClient) -> None:
    create_account(client)

    response = client.post(
        "/api/v1/auth/login",
        json={"email": "taylor@example.com", "password": PASSWORD},
    )

    assert response.status_code == 200
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert f"samesite={get_settings().refresh_cookie_samesite}" in cookie
    assert "path=/api/v1/auth" in cookie
    if get_settings().refresh_cookie_secure:
        assert "secure" in cookie
    else:
        assert "secure" not in cookie


def test_refresh_rotates_cookie_and_rejects_reuse(client: TestClient) -> None:
    create_account(client)
    login(client)
    old_refresh_token = client.cookies.get(get_settings().refresh_cookie_name)
    assert old_refresh_token

    refreshed = client.post("/api/v1/auth/refresh")
    assert refreshed.status_code == 200
    assert refreshed.json()["access_token"]
    new_refresh_token = client.cookies.get(get_settings().refresh_cookie_name)
    assert new_refresh_token
    assert new_refresh_token != old_refresh_token

    client.cookies.set(
        get_settings().refresh_cookie_name,
        old_refresh_token,
        domain="testserver.local",
        path="/api/v1/auth",
    )
    replayed = client.post("/api/v1/auth/refresh")

    assert replayed.status_code == 401
    assert replayed.json()["detail"]["code"] == "refresh_token_reused"
    client.cookies.set(
        get_settings().refresh_cookie_name,
        new_refresh_token,
        domain="testserver.local",
        path="/api/v1/auth",
    )
    revoked_family = client.post("/api/v1/auth/refresh")
    assert revoked_family.status_code == 401


def test_refresh_rejects_untrusted_origin(client: TestClient) -> None:
    create_account(client)
    login(client)

    response = client.post(
        "/api/v1/auth/refresh",
        headers={"Origin": "https://untrusted.example"},
    )

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "origin_not_allowed"


def test_logout_revokes_refresh_cookie(client: TestClient) -> None:
    create_account(client)
    credentials = login(client)
    response = client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {credentials['access_token']}"},
    )

    assert response.status_code == 204
    assert "max-age=0" in response.headers["set-cookie"].lower()
    refresh_response = client.post("/api/v1/auth/refresh")
    assert refresh_response.status_code == 401


def test_health_and_openapi_are_available(client: TestClient) -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}
    assert client.get("/docs").status_code == 200
    schema = client.get("/openapi.json")

    assert schema.status_code == 200
    assert "/api/v1/auth/signup" in schema.json()["paths"]
    bearer_scheme = schema.json()["components"]["securitySchemes"]["HTTPBearer"]
    assert bearer_scheme == {"type": "http", "scheme": "bearer"}


def test_cors_preflight_allows_local_frontend_origins(client: TestClient) -> None:
    for origin in (
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://session-replay-5g.vercel.app",
        "https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app",
    ):
        response = client.options(
            "/api/v1/auth/signup",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization, content-type",
            },
        )

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin
        assert response.headers["access-control-allow-credentials"] == "true"
        allowed_headers = response.headers["access-control-allow-headers"].lower()
        assert "authorization" in allowed_headers
        assert "content-type" in allowed_headers

    for origin in (
        "https://session-replay-5g.vercel.app",
        "https://session-replay-5g-pnvvsourd-amigos-1cfb.vercel.app",
    ):
        unauthorized = client.get(
            "/api/v1/projects",
            headers={"Origin": origin},
        )
        assert unauthorized.status_code == 401
        assert unauthorized.headers["access-control-allow-origin"] == origin
        assert unauthorized.headers["access-control-allow-credentials"] == "true"

    blocked = client.options(
        "/api/v1/auth/signup",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert blocked.status_code == 400
    assert "access-control-allow-origin" not in blocked.headers


def test_refresh_distinguishes_missing_and_expired_cookies(client: TestClient) -> None:
    missing = client.post(
        "/api/v1/auth/refresh",
        headers={"Origin": "https://session-replay-5g.vercel.app"},
    )
    assert missing.status_code == 401
    assert missing.json()["detail"]["code"] == "missing_refresh_token"
    assert missing.headers["access-control-allow-origin"] == "https://session-replay-5g.vercel.app"
    assert missing.headers["access-control-allow-credentials"] == "true"

    create_account(client)
    login(client)
    with SessionLocal() as db:
        token_record = db.scalar(select(RefreshToken))
        assert token_record is not None
        token_record.expires_at = datetime.now(UTC) - timedelta(minutes=1)
        db.commit()

    expired = client.post(
        "/api/v1/auth/refresh",
        headers={"Origin": "https://session-replay-5g.vercel.app"},
    )
    assert expired.status_code == 401
    assert expired.json()["detail"]["code"] == "expired_refresh_token"
    assert "max-age=0" in expired.headers["set-cookie"].lower()
