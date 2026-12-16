import re
from uuid import uuid4

from fastapi.testclient import TestClient
from psycopg._queries import PostgresQuery
from psycopg.adapt import Transformer
from sqlalchemy import event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from tests.replay_helpers import PROJECT_BODY, create_owner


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
