from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fastapi.testclient import TestClient

from tests.replay_helpers import PROJECT_BODY, create_owner, ingest_project_session


def test_project_analytics_sessions_and_replay_are_isolated(client: TestClient) -> None:
    token = create_owner(client)
    headers = {"Authorization": f"Bearer {token}"}
    first = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    second = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Second"},
        headers=headers,
    ).json()
    shared_session_id = str(uuid4())
    ingest_project_session(
        client,
        project_key=first["project_key"],
        session_id=shared_session_id,
        second_page=True,
        session_metadata={
            "device_category": "Desktop",
            "browser_name": "Chrome",
            "browser_version": "124",
            "os_name": "Windows",
            "os_version": "Unknown",
        },
    )
    ingest_project_session(
        client,
        project_key=second["project_key"],
        session_id=shared_session_id,
        second_page=False,
        session_metadata={
            "device_category": "Mobile",
            "browser_name": "Safari",
            "browser_version": "17",
            "os_name": "iOS",
            "os_version": "17.4",
        },
    )

    first_analytics = client.get(
        f"/api/v1/projects/{first['id']}/analytics",
        headers=headers,
    )
    second_analytics = client.get(
        f"/api/v1/projects/{second['id']}/analytics",
        headers=headers,
    )
    first_sessions = client.get(
        f"/api/v1/projects/{first['id']}/sessions",
        headers=headers,
    )
    first_session = client.get(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}",
        headers=headers,
    )
    other_project_session = client.get(
        f"/api/v1/projects/{second['id']}/sessions/{shared_session_id}",
        headers=headers,
    )

    assert first_analytics.status_code == second_analytics.status_code == 200
    assert first_analytics.json()["total_sessions"] == 1
    assert first_analytics.json()["total_page_views"] == 2
    assert first_analytics.json()["total_clicks"] == 1
    assert first_analytics.json()["scroll_depth_percent"] == 80
    assert first_analytics.json()["average_session_duration_seconds"] == 60
    assert {
        page["page_url"]: page["views"]
        for page in first_analytics.json()["most_visited_pages"]
    } == {
        "https://example.com/": 1,
        "https://example.com/pricing": 1,
    }
    assert second_analytics.json()["total_sessions"] == 1
    assert second_analytics.json()["total_page_views"] == 1
    assert first_analytics.json()["device_breakdown"] == [
        {"name": "Desktop", "version": None, "sessions": 1},
    ]
    assert first_analytics.json()["browser_breakdown"] == [
        {"name": "Chrome", "version": "124", "sessions": 1},
    ]
    assert first_analytics.json()["operating_system_breakdown"] == [
        {"name": "Windows", "version": "Unknown", "sessions": 1},
    ]
    assert second_analytics.json()["device_breakdown"] == [
        {"name": "Mobile", "version": None, "sessions": 1},
    ]
    assert second_analytics.json()["browser_breakdown"] == [
        {"name": "Safari", "version": "17", "sessions": 1},
    ]
    assert second_analytics.json()["operating_system_breakdown"] == [
        {"name": "iOS", "version": "17.4", "sessions": 1},
    ]
    assert len(first_sessions.json()) == 1
    assert first_sessions.json()[0]["session_id"] == shared_session_id
    assert first_sessions.json()[0]["started_at"].endswith("Z")
    assert first_sessions.json()[0]["frustration_events"] == 1
    assert first_sessions.json()[0]["browser_name"] == "Chrome"
    assert first_sessions.json()[0]["device_category"] == "Desktop"
    assert first_sessions.json()[0]["recording_status"] == "Interrupted"
    assert first_sessions.json()[0]["scroll_event_count"] == 1
    assert first_sessions.json()[0]["total_event_count"] == 7
    assert first_session.status_code == other_project_session.status_code == 200
    replay_events = first_session.json()["events"]
    assert [event["timestamp"] for event in replay_events] == sorted(
        event["timestamp"] for event in replay_events
    )
    assert first_session.json()["has_more_events"] is False
    first_page = client.get(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}?limit=2&offset=0",
        headers=headers,
    )
    second_page = client.get(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}?limit=2&offset=2",
        headers=headers,
    )
    assert first_page.status_code == second_page.status_code == 200
    assert len(first_page.json()["events"]) == 2
    assert first_page.json()["event_offset"] == 0
    assert first_page.json()["has_more_events"] is True
    assert second_page.json()["event_offset"] == 2
    assert second_page.json()["has_more_events"] is True
    assert first_page.json()["events"] + second_page.json()["events"] == replay_events[:4]
    snapshot = next(event for event in replay_events if event["event_type"] == "rrweb:full-snapshot")
    input_event = next(event for event in replay_events if event["event_type"] == "rrweb:incremental")
    assert snapshot["data"]["data"]["node"]["attributes"]["value"] == ""
    assert input_event["data"]["data"]["payload"]["text"] == ""
    assert "private-value" not in first_session.text
    assert "private-input" not in first_session.text


def test_project_session_endpoints_require_owner_and_filter_project(client: TestClient) -> None:
    token = create_owner(client)
    project = client.post(
        "/api/v1/projects",
        json=PROJECT_BODY,
        headers={"Authorization": f"Bearer {token}"},
    ).json()
    missing_session = client.get(
        f"/api/v1/projects/{project['id']}/sessions/{uuid4()}",
        headers={"Authorization": f"Bearer {token}"},
    )
    unauthenticated = client.get(f"/api/v1/projects/{project['id']}/sessions")
    empty_analytics = client.get(
        f"/api/v1/projects/{project['id']}/analytics",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert missing_session.status_code == 404
    assert unauthenticated.status_code == 401
    assert empty_analytics.status_code == 200
    assert empty_analytics.json()["total_sessions"] == 0
    assert empty_analytics.json()["recent_sessions"] == []


def test_legacy_sessions_without_metadata_are_counted_as_unknown(client: TestClient) -> None:
    token = create_owner(client)
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    ingest_project_session(
        client,
        project_key=project["project_key"],
        session_id=str(uuid4()),
        second_page=False,
    )

    analytics = client.get(
        f"/api/v1/projects/{project['id']}/analytics",
        headers=headers,
    )

    assert analytics.status_code == 200
    assert analytics.json()["device_breakdown"] == [
        {"name": "Unknown", "version": None, "sessions": 1},
    ]
    assert analytics.json()["browser_breakdown"] == [
        {"name": "Unknown", "version": "Unknown", "sessions": 1},
    ]
    assert analytics.json()["operating_system_breakdown"] == [
        {"name": "Unknown", "version": "Unknown", "sessions": 1},
    ]


def test_recording_statuses_follow_explicit_lifecycle_events(client: TestClient) -> None:
    token = create_owner(client)
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    now = datetime.now(UTC)
    scenarios = {
        "Recording": [
            ("recording_started", now - timedelta(seconds=20)),
            ("recording_heartbeat", now - timedelta(seconds=2)),
        ],
        "Completed": [
            ("recording_started", now - timedelta(minutes=2)),
            ("recording_ended", now - timedelta(seconds=2)),
        ],
        "Interrupted": [
            ("recording_started", now - timedelta(minutes=5)),
        ],
        "Failed": [
            ("recording_started", now - timedelta(minutes=1)),
            ("recording_failed", now - timedelta(seconds=5)),
        ],
    }
    session_ids: dict[str, str] = {}
    for expected_status, lifecycle in scenarios.items():
        session_id = str(uuid4())
        session_ids[expected_status] = session_id
        events = [
            {
                "event_id": str(uuid4()),
                "timestamp": (now - timedelta(seconds=30)).isoformat(),
                "event_type": "page_view",
                "data": {"page_url": "https://example.com/"},
            },
            *[
                {
                    "event_id": str(uuid4()),
                    "timestamp": timestamp.isoformat(),
                    "event_type": event_type,
                    "data": {},
                }
                for event_type, timestamp in lifecycle
            ],
        ]
        response = client.post(
            "/api/v1/ingest/events",
            json={
                "project_key": project["project_key"],
                "session_id": session_id,
                "events": events,
            },
            headers={"Origin": "https://example.com"},
        )
        assert response.status_code == 202

    sessions = client.get(
        f"/api/v1/projects/{project['id']}/sessions",
        headers=headers,
    )
    session_rows = sessions.json()
    statuses = {row["session_id"]: row["recording_status"] for row in session_rows}

    assert {
        expected: statuses[session_id]
        for expected, session_id in session_ids.items()
    } == {
        "Recording": "Recording",
        "Completed": "Completed",
        "Interrupted": "Interrupted",
        "Failed": "Failed",
    }
    assert all(row["total_event_count"] == 1 for row in session_rows)


def test_delete_project_session_removes_only_target_project_session(client: TestClient) -> None:
    owner_token = create_owner(client)
    client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Other User",
            "email": "other-delete-session@example.com",
            "password": "Strong-Password-123!",
        },
    )
    other_token = client.post(
        "/api/v1/auth/login",
        json={"email": "other-delete-session@example.com", "password": "Strong-Password-123!"},
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {owner_token}"}
    other_headers = {"Authorization": f"Bearer {other_token}"}

    first = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    second = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Second"},
        headers=headers,
    ).json()
    shared_session_id = str(uuid4())
    ingest_project_session(
        client,
        project_key=first["project_key"],
        session_id=shared_session_id,
        second_page=False,
    )
    ingest_project_session(
        client,
        project_key=second["project_key"],
        session_id=shared_session_id,
        second_page=False,
    )

    forbidden = client.delete(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}",
        headers=other_headers,
    )
    assert forbidden.status_code == 404

    deleted = client.delete(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}",
        headers=headers,
    )
    assert deleted.status_code == 204
    assert client.get(f"/api/v1/projects/{first['id']}/sessions", headers=headers).json() == []
    assert len(client.get(f"/api/v1/projects/{second['id']}/sessions", headers=headers).json()) == 1
    assert client.delete(
        f"/api/v1/projects/{first['id']}/sessions/{shared_session_id}",
        headers=headers,
    ).status_code == 404


def test_paused_pagehide_session_stays_interrupted_and_masks_emails(
    client: TestClient,
) -> None:
    token = create_owner(client)
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    session_id = str(uuid4())
    past = datetime.now(UTC) - timedelta(minutes=3)

    response = client.post(
        "/api/v1/ingest/events",
        json={
            "project_key": project["project_key"],
            "session_id": session_id,
            "pseudonymous_user_id": "usr_testuser99",
            "events": [
                {
                    "event_id": str(uuid4()),
                    "timestamp": past.isoformat(),
                    "event_type": "recording_started",
                    "data": {},
                },
                {
                    "event_id": str(uuid4()),
                    "timestamp": (past + timedelta(seconds=10)).isoformat(),
                    "event_type": "rrweb:full-snapshot",
                    "data": {
                        "type": 2,
                        "timestamp": 1000,
                        "data": {
                            "node": {
                                "type": 3,
                                "textContent": "Signed in as user@gmail.com",
                            }
                        },
                    },
                },
                {
                    "event_id": str(uuid4()),
                    "timestamp": (past + timedelta(seconds=15)).isoformat(),
                    "event_type": "recording_paused",
                    "data": {"reason": "pagehide"},
                },
            ],
        },
        headers={"Origin": "https://example.com"},
    )
    assert response.status_code == 202

    sessions = client.get(
        f"/api/v1/projects/{project['id']}/sessions",
        headers=headers,
    ).json()
    assert len(sessions) == 1
    assert sessions[0]["recording_status"] == "Interrupted"
    assert sessions[0]["pseudonymous_user_id"] == "usr_testuser99"

    detail = client.get(
        f"/api/v1/projects/{project['id']}/sessions/{session_id}",
        headers=headers,
    )
    assert "user@gmail.com" not in detail.text
    assert "[redacted-email]" in detail.text
