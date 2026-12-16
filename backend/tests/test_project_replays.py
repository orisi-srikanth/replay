from datetime import UTC, datetime, timedelta
import re
from uuid import uuid4

from fastapi.testclient import TestClient
from psycopg._queries import PostgresQuery
from psycopg.adapt import Transformer
from sqlalchemy import event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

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


def test_project_analytics_page_views_group_by_is_postgresql_compatible(
    client: TestClient,
) -> None:
    token = create_owner(client)
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers).json()
    other_project = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Other"},
        headers=headers,
    ).json()

    page_urls = [
        "https://example.com/home",
        "https://example.com/home",
        "https://example.com/home",
        "https://example.com/pricing",
        "https://example.com/pricing",
        "https://example.com/docs",
    ]
    ingest_response = client.post(
        "/api/v1/ingest/events",
        json={
            "project_key": project["project_key"],
            "session_id": str(uuid4()),
            "events": [
                {
                    "event_id": str(uuid4()),
                    "timestamp": f"2026-12-15T10:00:0{idx}Z",
                    "event_type": "page_view",
                    "data": {"page_url": url},
                }
                for idx, url in enumerate(page_urls)
            ],
        },
        headers={"Origin": "https://example.com"},
    )
    assert ingest_response.status_code == 202

    other_ingest = client.post(
        "/api/v1/ingest/events",
        json={
            "project_key": other_project["project_key"],
            "session_id": str(uuid4()),
            "events": [
                {
                    "event_id": str(uuid4()),
                    "timestamp": "2026-12-15T10:00:00Z",
                    "event_type": "page_view",
                    "data": {"page_url": "https://example.com/other-only"},
                }
            ],
        },
        headers={"Origin": "https://example.com"},
    )
    assert other_ingest.status_code == 202

    captured_statements = []

    def capture_statement(orm_execute_state) -> None:
        captured_statements.append(orm_execute_state.statement)

    event.listen(Session, "do_orm_execute", capture_statement)
    try:
        analytics = client.get(
            f"/api/v1/projects/{project['id']}/analytics",
            headers=headers,
        )
    finally:
        event.remove(Session, "do_orm_execute", capture_statement)

    assert analytics.status_code == 200
    payload = analytics.json()
    assert payload["total_page_views"] == 6
    assert payload["most_visited_pages"] == [
        {"page_url": "https://example.com/home", "views": 3},
        {"page_url": "https://example.com/pricing", "views": 2},
        {"page_url": "https://example.com/docs", "views": 1},
    ]

    pg_dialect = postgresql.dialect()
    pg_compiled = [
        stmt.compile(dialect=pg_dialect)
        for stmt in captured_statements
        if getattr(stmt, "_group_by_clauses", ())
    ]
    page_view_queries = [
        compiled
        for compiled in pg_compiled
        if "replay_events.payload ->>" in str(compiled)
        and compiled.params.get("event_type_1") == "page_view"
    ]
    assert len(page_view_queries) == 1

    page_view_compiled = page_view_queries[0]
    sql_text = " ".join(str(page_view_compiled).split())
    select_match = re.search(r"^SELECT (.+?) AS [A-Za-z0-9_]+, count\(\*\)", sql_text)
    group_by_match = re.search(r"GROUP BY (.+?) ORDER BY ", sql_text)
    assert select_match is not None
    assert group_by_match is not None
    assert select_match.group(1) == group_by_match.group(1)

    pg_query = PostgresQuery(Transformer())
    pg_query.convert(str(page_view_compiled), page_view_compiled.params)
    wire_sql = " ".join(pg_query.query.decode("utf-8").split())
    wire_select_match = re.search(
        r"^SELECT (.+?) AS [A-Za-z0-9_]+, count\(\*\)",
        wire_sql,
    )
    wire_group_by_match = re.search(r"GROUP BY (.+?) ORDER BY ", wire_sql)
    assert wire_select_match is not None
    assert wire_group_by_match is not None
    assert wire_select_match.group(1) == wire_group_by_match.group(1)

    metadata_queries = [
        compiled
        for compiled in pg_compiled
        if "replay_session_metadata" in str(compiled)
    ]
    assert len(metadata_queries) == 3
    for compiled in metadata_queries:
        meta_query = PostgresQuery(Transformer())
        meta_query.convert(str(compiled), compiled.params)
        meta_wire_sql = " ".join(meta_query.query.decode("utf-8").split())
        meta_select = re.search(r"^SELECT (.+?), count\(distinct", meta_wire_sql)
        meta_group_by = re.search(r"GROUP BY (.+?) ORDER BY ", meta_wire_sql)
        assert meta_select is not None
        assert meta_group_by is not None
        select_exprs = [
            re.sub(r"\s+AS\s+\w+$", "", part.strip())
            for part in re.split(r",\s*(?=coalesce\()", meta_select.group(1))
        ]
        group_exprs = [
            part.strip()
            for part in re.split(r",\s*(?=coalesce\()", meta_group_by.group(1))
        ]
        assert select_exprs == group_exprs
