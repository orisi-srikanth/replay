from uuid import uuid4

from fastapi.testclient import TestClient

PASSWORD = "Strong-Password-123!"
PROJECT_BODY = {
    "website_name": "Replay Site",
    "website_url": "https://example.com",
    "industry": "Technology",
}


def create_owner(client: TestClient) -> str:
    client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Replay Owner",
            "email": "analytics-owner@example.com",
            "password": PASSWORD,
        },
    )
    login = client.post(
        "/api/v1/auth/login",
        json={"email": "analytics-owner@example.com", "password": PASSWORD},
    )
    return login.json()["access_token"]


def ingest_project_session(
    client: TestClient,
    *,
    project_key: str,
    session_id: str,
    second_page: bool,
    session_metadata: dict[str, str] | None = None,
) -> None:
    events = [
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:00:00Z",
            "event_type": "page_view",
            "data": {"page_url": "https://example.com/" if second_page else "https://example.com/other"},
        },
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:00:10Z",
            "event_type": "click",
            "data": {"x": 20, "y": 30, "interactive": True},
        },
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:00:20Z",
            "event_type": "scroll",
            "data": {
                "y": 700,
                "depth_percent": 80,
                "max_depth_percent": 80,
                "document_height": 1000,
                "viewport_height": 300,
            },
        },
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:00:25Z",
            "event_type": "rage_click",
            "data": {"x": 20, "y": 30, "click_count": 3},
        },
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:00:30Z",
            "event_type": "rrweb:full-snapshot",
            "data": {
                "event": {
                    "type": 2,
                    "timestamp": 1797338430000,
                    "data": {"node": {"attributes": {"value": "private-value"}}},
                },
                "page_url": "https://example.com/",
            },
        },
        {
            "event_id": str(uuid4()),
            "timestamp": "2026-12-15T10:01:00Z",
            "event_type": "rrweb:incremental",
            "data": {
                "event": {
                    "type": 3,
                    "timestamp": 1797338460000,
                    "data": {"source": 5, "payload": {"text": "private-input"}},
                },
                "page_url": "https://example.com/",
            },
        },
    ]
    if second_page:
        events.insert(
            1,
            {
                "event_id": str(uuid4()),
                "timestamp": "2026-12-15T10:00:05Z",
                "event_type": "page_view",
                "data": {"page_url": "https://example.com/pricing"},
            },
        )
    batch = {
        "project_key": project_key,
        "session_id": session_id,
        "events": events,
    }
    if session_metadata is not None:
        batch["session_metadata"] = session_metadata
    response = client.post(
        "/api/v1/ingest/events",
        json=batch,
        headers={"Origin": "https://example.com"},
    )
    assert response.status_code == 202
