import json
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.database import SessionLocal
from app.models.replay_event import ReplayEvent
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
