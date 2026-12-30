import gzip
import json
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.database import SessionLocal
from app.models.replay_event import ReplayEvent
from app.models.replay_event_chunk import ReplayEventChunk
from app.models.replay_session_metadata import ReplaySessionMetadata

PASSWORD = "Strong-Password-123!"
PROJECT_BODY = {
    "website_name": "Replay Fixture",
    "website_url": "https://example.com",
    "industry": "Technology",
}


def create_project(client: TestClient) -> tuple[str, str]:
    signup = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Replay Owner",
            "email": "replay-owner@example.com",
            "password": PASSWORD,
        },
    )
    assert signup.status_code == 201
    login = client.post(
        "/api/v1/auth/login",
        json={"email": "replay-owner@example.com", "password": PASSWORD},
    )
    token = login.json()["access_token"]
    project = client.post(
        "/api/v1/projects",
        json=PROJECT_BODY,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert project.status_code == 201
    body = project.json()
    return body["id"], body["project_key"]


def event_batch(project_key: str, event_id: str | None = None) -> dict:
    return {
        "project_key": project_key,
        "session_id": str(uuid4()),
        "events": [
            {
                "event_id": event_id or str(uuid4()),
                "timestamp": "2026-12-15T12:00:00Z",
                "event_type": "rrweb:incremental",
                "data": {"type": 3, "payload": {"source": 2}},
            }
        ],
    }


def test_multiple_allowed_origins_control_ingestion(client: TestClient) -> None:
    signup = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Origins Owner",
            "email": "origins-owner@example.com",
            "password": PASSWORD,
        },
    )
    assert signup.status_code == 201
    token = client.post(
        "/api/v1/auth/login",
        json={"email": "origins-owner@example.com", "password": PASSWORD},
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    created = client.post(
        "/api/v1/projects",
        json={
            "website_name": "Multi Origin App",
            "website_url": "https://app.example.com/dashboard",
            "industry": "Technology",
            "allowed_origins": [
                "https://staging.example.com/",
                "http://localhost:5173",
            ],
        },
        headers=headers,
    )
    assert created.status_code == 201
    body = created.json()
    project_id = body["id"]
    project_key = body["project_key"]
    assert body["allowed_origins"] == [
        "https://app.example.com",
        "https://staging.example.com",
        "http://localhost:5173",
    ]

    for allowed_origin in (
        "https://app.example.com",
        "https://staging.example.com",
        "http://localhost:5173",
    ):
        resp = client.post(
            "/v1/ingest",
            json=event_batch(project_key),
            headers={"Origin": allowed_origin},
        )
        assert resp.status_code == 202

    blocked = client.post(
        "/v1/ingest",
        json=event_batch(project_key),
        headers={"Origin": "https://evil.example.com"},
    )
    assert blocked.status_code == 403

    bad_wildcard = client.patch(
        f"/api/v1/projects/{project_id}",
        json={"allowed_origins": ["https://*.example.com"]},
        headers=headers,
    )
    assert bad_wildcard.status_code == 422

    updated = client.patch(
        f"/api/v1/projects/{project_id}",
        json={"allowed_origins": ["https://prod.example.com"]},
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["allowed_origins"] == ["https://prod.example.com"]
    assert client.post(
        "/v1/ingest",
        json=event_batch(project_key),
        headers={"Origin": "https://staging.example.com"},
    ).status_code == 403
    assert client.post(
        "/v1/ingest",
        json=event_batch(project_key),
        headers={"Origin": "https://prod.example.com"},
    ).status_code == 202


def test_ingestion_stores_events_and_is_idempotent(client: TestClient) -> None:
    _, project_key = create_project(client)
    batch = event_batch(project_key)
    headers = {"Origin": "https://example.com"}

    first = client.post("/api/v1/ingest/events", json=batch, headers=headers)
    repeated = client.post(
        "/api/v1/ingest/events",
        content=json.dumps(batch),
        headers={**headers, "Content-Type": "text/plain;charset=UTF-8"},
    )

    assert first.status_code == 202
    assert first.json() == {"accepted": 1, "received": 1}
    assert repeated.status_code == 202
    assert repeated.json() == {"accepted": 0, "received": 1}
    with SessionLocal() as db:
        stored_events = db.scalars(select(ReplayEvent)).all()
    assert len(stored_events) == 1
    assert stored_events[0].event_type == "rrweb:incremental"
    assert stored_events[0].payload == {"type": 3, "payload": {"source": 2}}


def test_ingestion_stores_session_metadata_once_per_project_session(
    client: TestClient,
) -> None:
    _, project_key = create_project(client)
    batch = event_batch(project_key)
    batch["session_metadata"] = {
        "device_category": "Desktop",
        "browser_name": "Chrome",
        "browser_version": "124",
        "os_name": "Windows",
        "os_version": "Unknown",
    }
    headers = {"Origin": "https://example.com"}
    first = client.post("/api/v1/ingest/events", json=batch, headers=headers)
    repeated = {
        **batch,
        "session_metadata": {
            **batch["session_metadata"],
            "device_category": "Mobile",
        },
        "events": [{**batch["events"][0], "event_id": str(uuid4())}],
    }
    second = client.post("/api/v1/ingest/events", json=repeated, headers=headers)

    assert first.status_code == second.status_code == 202
    with SessionLocal() as db:
        metadata_rows = db.scalars(select(ReplaySessionMetadata)).all()
    assert len(metadata_rows) == 1
    assert metadata_rows[0].device_category == "Desktop"
    assert metadata_rows[0].browser_name == "Chrome"


def test_ingestion_rejects_bad_key_and_unmatched_origin(client: TestClient) -> None:
    _, project_key = create_project(client)
    batch = event_batch(project_key)

    invalid_key = client.post(
        "/api/v1/ingest/events",
        json={**batch, "project_key": f"bc_live_A{'Z' * 22}9"},
        headers={"Origin": "https://example.com"},
    )
    invalid_origin = client.post(
        "/api/v1/ingest/events",
        json=batch,
        headers={"Origin": "https://attacker.example"},
    )

    assert invalid_key.status_code == 401
    assert invalid_key.json()["detail"]["code"] == "invalid_project_key"
    assert invalid_origin.status_code == 403
    assert invalid_origin.json()["detail"]["code"] == "origin_not_allowed"


def test_ingestion_cors_allows_project_origins_without_credentials(
    client: TestClient,
) -> None:
    preflight = client.options(
        "/api/v1/ingest/events",
        headers={
            "Origin": "https://example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert preflight.status_code == 204
    assert preflight.headers["access-control-allow-origin"] == "*"
    assert "POST" in preflight.headers["access-control-allow-methods"]


def test_ingestion_stores_pseudonymous_user_id_and_rejects_raw_email(
    client: TestClient,
) -> None:
    _, project_key = create_project(client)
    headers = {"Origin": "https://example.com"}

    rejected = client.post(
        "/api/v1/ingest/events",
        json={**event_batch(project_key), "pseudonymous_user_id": "alice@gmail.com"},
        headers=headers,
    )
    assert rejected.status_code == 422

    first_batch = {
        **event_batch(project_key),
        "pseudonymous_user_id": "usr_alpha123",
    }
    second_batch = {
        **event_batch(project_key),
        "pseudonymous_user_id": "usr_alpha123",
    }
    first = client.post("/api/v1/ingest/events", json=first_batch, headers=headers)
    second = client.post("/api/v1/ingest/events", json=second_batch, headers=headers)

    assert first.status_code == second.status_code == 202
    with SessionLocal() as db:
        metadata_rows = db.scalars(select(ReplaySessionMetadata)).all()
    assert len(metadata_rows) == 2
    assert {row.pseudonymous_user_id for row in metadata_rows} == {"usr_alpha123"}
    assert len({row.session_id for row in metadata_rows}) == 2


def test_chunked_large_snapshot_and_gzip_ingestion(client: TestClient) -> None:
    project_id, project_key = create_project(client)
    session_id = str(uuid4())
    event_id = str(uuid4())
    large_payload = {"type": 2, "data": {"html": "x" * 120_000}}
    serialized = json.dumps(large_payload)
    midpoint = len(serialized) // 2
    headers = {"Origin": "https://example.com"}

    # Send chunk 1 first (out of order) compressed with gzip, then duplicate chunk 1, then chunk 0.
    first_batch = gzip.compress(
        json.dumps(
            {
                "project_key": project_key,
                "session_id": session_id,
                "pseudonymous_user_id": "usr_chunked1",
                "event_chunks": [
                    {
                        "event_id": event_id,
                        "timestamp": "2026-12-15T12:00:00Z",
                        "event_type": "rrweb:2",
                        "chunk_index": 1,
                        "total_chunks": 2,
                        "payload_chunk": serialized[midpoint:],
                    }
                ],
            }
        ).encode("utf-8")
    )
    resp1 = client.post(
        "/api/v1/ingest/events",
        content=first_batch,
        headers={
            **headers,
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
        },
    )
    assert resp1.status_code == 202
    assert resp1.json() == {"accepted": 1, "received": 1}

    second_batch = {
        "project_key": project_key,
        "session_id": session_id,
        "event_chunks": [
            {
                "event_id": event_id,
                "timestamp": "2026-12-15T12:00:00Z",
                "event_type": "rrweb:2",
                "chunk_index": 1,
                "total_chunks": 2,
                "payload_chunk": serialized[midpoint:],
            },
            {
                "event_id": event_id,
                "timestamp": "2026-12-15T12:00:00Z",
                "event_type": "rrweb:2",
                "chunk_index": 0,
                "total_chunks": 2,
                "payload_chunk": serialized[:midpoint],
            },
        ],
    }
    resp2 = client.post("/api/v1/ingest/events", json=second_batch, headers=headers)
    assert resp2.status_code == 202
    assert resp2.json() == {"accepted": 1, "received": 2}

    with SessionLocal() as db:
        events = db.scalars(select(ReplayEvent)).all()
        remaining_chunks = db.scalars(select(ReplayEventChunk)).all()
    assert len(events) == 1
    assert str(events[0].event_id) == event_id
    assert events[0].payload == large_payload
    assert remaining_chunks == []

    bad_gzip = client.post(
        "/api/v1/ingest/events",
        content=b"not-valid-gzip",
        headers={**headers, "Content-Type": "application/json", "Content-Encoding": "gzip"},
    )
    assert bad_gzip.status_code == 422

    # Ensure owner CORS preflight allows Content-Encoding on ingestion endpoint.
    preflight = client.options(
        "/api/v1/ingest/events",
        headers={
            "Origin": "https://example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, content-encoding",
        },
    )
    assert preflight.status_code == 204
    assert "content-encoding" in preflight.headers["access-control-allow-headers"].lower()

    late_dup = client.post(
        "/api/v1/ingest/events",
        json={
            "project_key": project_key,
            "session_id": session_id,
            "event_chunks": [
                {
                    "event_id": event_id,
                    "timestamp": "2026-12-15T12:00:00Z",
                    "event_type": "rrweb:2",
                    "chunk_index": 0,
                    "total_chunks": 2,
                    "payload_chunk": serialized[:midpoint],
                }
            ],
        },
        headers=headers,
    )
    assert late_dup.status_code == 202
    assert late_dup.json() == {"accepted": 0, "received": 1}
    with SessionLocal() as db:
        assert db.scalars(select(ReplayEventChunk)).all() == []
    assert project_id


def test_loopback_origin_aliases_allowed_in_non_production_only(
    client: TestClient,
    monkeypatch,
) -> None:
    signup = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Loopback Owner",
            "email": "loopback-owner@example.com",
            "password": PASSWORD,
        },
    )
    assert signup.status_code == 201
    token = client.post(
        "/api/v1/auth/login",
        json={"email": "loopback-owner@example.com", "password": PASSWORD},
    ).json()["access_token"]
    created = client.post(
        "/api/v1/projects",
        json={
            "website_name": "Local Vite App",
            "website_url": "http://localhost:5174/",
            "industry": "Technology",
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert created.status_code == 201
    project_key = created.json()["project_key"]

    same_port_alias = client.post(
        "/api/v1/ingest/events",
        json=event_batch(project_key),
        headers={"Origin": "http://127.0.0.1:5174"},
    )
    wrong_port = client.post(
        "/api/v1/ingest/events",
        json=event_batch(project_key),
        headers={"Origin": "http://127.0.0.1:5173"},
    )
    assert same_port_alias.status_code == 202
    assert wrong_port.status_code == 403

    monkeypatch.setattr(
        "app.api.v1.ingest.get_settings",
        lambda: type("ProdSettings", (), {"app_env": "production"})(),
    )
    strict_prod = client.post(
        "/api/v1/ingest/events",
        json=event_batch(project_key),
        headers={"Origin": "http://127.0.0.1:5174"},
    )
    assert strict_prod.status_code == 403
