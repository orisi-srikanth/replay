import gzip
import json
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.requests import Request

from app.core.config import Settings
from app.core.database import SessionLocal
from app.core.limiter import client_ip_key
from app.main import app
from app.models.replay_event import ReplayEvent
from tests.test_ingest import PASSWORD, create_project


def test_openapi_schema_has_no_inline_defs_for_redoc(client: TestClient) -> None:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    raw = response.text
    assert "$defs" not in raw
    spec = response.json()
    ingest_body_schema = spec["paths"]["/api/v1/ingest/events"]["post"]["requestBody"][
        "content"
    ]["application/json"]["schema"]
    assert ingest_body_schema == {"$ref": "#/components/schemas/IngestBatch"}
    schemas = spec["components"]["schemas"]
    for model_name in ("IngestBatch", "IngestEvent", "IngestEventChunk", "SessionMetadata"):
        assert model_name in schemas


def test_collector_health_readiness_and_shutdown_probes(client: TestClient) -> None:
    assert client.get("/livez").json() == {"status": "ok"}
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.get("/readyz").status_code == 200
    assert client.get("/readyz").json() == {"status": "ready"}
    assert client.get("/health").json() == {"status": "ok"}

    app.state.shutting_down = True
    try:
        unready = client.get("/readyz")
        assert unready.status_code == 503
        assert unready.json() == {"status": "shutting_down"}
    finally:
        app.state.shutting_down = False


def test_v1_config_ingest_beacon_and_sdk_error_endpoints(client: TestClient) -> None:
    created_project_id, project_key = create_project(client)

    for prefix in ("/v1/config", "/api/v1/config"):
        cfg_resp = client.get(f"{prefix}/{project_key}")
        assert cfg_resp.status_code == 200
        assert cfg_resp.headers["cache-control"] == "public, max-age=300"
        assert cfg_resp.headers["access-control-allow-origin"] == "*"
        assert cfg_resp.json()["enabled"] is True
        assert cfg_resp.json()["maskingMode"] == "strict"
        assert cfg_resp.json()["requireConsent"] is False
        assert cfg_resp.json()["phi"] is True

    missing_cfg = client.get("/v1/config/bc_live_Z00000000000000000000000")
    assert missing_cfg.status_code == 404

    login = client.post(
        "/api/v1/auth/login",
        json={"email": "replay-owner@example.com", "password": PASSWORD},
    )
    auth_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    patch_resp = client.patch(
        f"/api/v1/projects/{created_project_id}",
        headers=auth_headers,
        json={
            "require_consent": True,
            "sample_rate": 25,
            "masking_mode": "inputs",
            "mask_selectors": [" .ssn ", ".ssn", "[data-private]"],
            "block_selectors": [".payment-form"],
            "phi": False,
            "retention_days": 60,
        },
    )
    assert patch_resp.status_code == 200
    patched = patch_resp.json()
    assert patched["require_consent"] is True
    assert patched["sample_rate"] == 25
    assert patched["masking_mode"] == "inputs"
    assert patched["mask_selectors"] == [".ssn", "[data-private]"]
    assert patched["block_selectors"] == [".payment-form"]
    assert patched["phi"] is False
    assert patched["retention_days"] == 60

    updated_cfg = client.get(f"/v1/config/{project_key}").json()
    assert updated_cfg["requireConsent"] is True
    assert updated_cfg["sampleRate"] == 0.25
    assert updated_cfg["maskingMode"] == "inputs"
    assert updated_cfg["maskSelectors"] == [".ssn", "[data-private]"]
    assert updated_cfg["blockedSelectors"] == [".payment-form"]
    assert updated_cfg["phi"] is False

    payload = {
        "project_key": project_key,
        "session_id": str(uuid4()),
        "visitor_id": str(uuid4()),
        "page_seq": 1,
        "batch_seq": 1,
        "sdk_version": "1.0.0",
        "client_ts": "2026-12-23T13:00:00Z",
        "events": [
            {
                "event_id": str(uuid4()),
                "timestamp": "2026-12-23T13:00:00Z",
                "event_type": "recording_started",
                "data": {},
            }
        ],
    }
    ingest_resp = client.post(
        "/v1/ingest",
        json=payload,
        headers={"Origin": "https://example.com"},
    )
    assert ingest_resp.status_code == 202
    assert ingest_resp.json() == {"accepted": 1, "received": 1}

    beacon_payload = {
        **payload,
        "batch_seq": 2,
        "events": [
            {
                "event_id": str(uuid4()),
                "timestamp": "2026-12-23T13:00:01Z",
                "event_type": "recording_paused",
                "data": {"reason": "pagehide"},
            }
        ],
    }
    beacon_resp = client.post(
        "/v1/beacon",
        content=json.dumps(beacon_payload),
        headers={
            "Origin": "https://example.com",
            "Content-Type": "text/plain;charset=UTF-8",
        },
    )
    assert beacon_resp.status_code == 202
    assert beacon_resp.json() == {"accepted": 1, "received": 1}

    err_resp = client.post(
        "/v1/sdk-errors",
        json={
            "sdk_version": "1.0.0",
            "message": "Simulated SDK error",
            "stack": "Error: boom",
        },
        headers={"Origin": "https://example.com"},
    )
    assert err_resp.status_code == 202
    assert err_resp.json() == {"accepted": True}
    assert err_resp.headers["access-control-allow-origin"] == "*"

    preflight = client.options(
        "/v1/config/test",
        headers={"Origin": "https://example.com"},
    )
    assert preflight.status_code == 204
    assert "GET" in preflight.headers["access-control-allow-methods"]


def test_unsupported_encoding_and_gzip_bomb_are_rejected(client: TestClient) -> None:
    _, project_key = create_project(client)
    headers = {"Origin": "https://example.com", "Content-Type": "application/json"}

    unsupported = client.post(
        "/api/v1/ingest/events",
        content=b"{}",
        headers={**headers, "Content-Encoding": "br"},
    )
    assert unsupported.status_code == 415
    assert unsupported.json()["detail"]["code"] == "unsupported_content_encoding"

    # 5.5 MB repeating JSON compresses well below 1 MB wire cap but exceeds 5 MB decompressed cap.
    bomb_json = json.dumps({"padding": "A" * 5_500_000}).encode("utf-8")
    bomb_gzip = gzip.compress(bomb_json)
    assert len(bomb_gzip) < 1_000_000
    bomb_resp = client.post(
        "/api/v1/ingest/events",
        content=bomb_gzip,
        headers={**headers, "Content-Encoding": "gzip"},
    )
    assert bomb_resp.status_code == 413


def test_multiple_stateless_collectors_reassemble_and_deduplicate_events(
    client: TestClient,
) -> None:
    project_id, project_key = create_project(client)
    session_id = str(uuid4())
    event_id = str(uuid4())
    payload = {"type": 2, "data": {"html": "<div>" + "z" * 100_000 + "</div>"}}
    serialized = json.dumps(payload)
    midpoint = len(serialized) // 2
    headers = {"Origin": "https://example.com"}

    collector_a = client
    with TestClient(app) as collector_b:
        resp_a = collector_a.post(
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
        resp_b = collector_b.post(
            "/api/v1/ingest/events",
            json={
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
                    }
                ],
            },
            headers=headers,
        )
        # Re-send duplicate chunk 0 to Collector B after assembly.
        dup_b = collector_b.post(
            "/api/v1/ingest/events",
            json={
                "project_key": project_key,
                "session_id": session_id,
                "events": [
                    {
                        "event_id": event_id,
                        "timestamp": "2026-12-15T12:00:00Z",
                        "event_type": "rrweb:2",
                        "data": payload,
                    }
                ],
            },
            headers=headers,
        )

        assert resp_a.status_code == resp_b.status_code == dup_b.status_code == 202
        assert dup_b.json() == {"accepted": 0, "received": 1}
        with SessionLocal() as db:
            stored = db.scalars(select(ReplayEvent)).all()
        assert len(stored) == 1
        assert stored[0].payload == payload
    assert project_id


def test_proxy_client_ip_resolution_and_edge_waf_policy(
    monkeypatch,
) -> None:
    prod = Settings(
        app_env="production",
        database_url="postgresql+psycopg://user:pass@localhost:5432/db",
        jwt_secret_key="test-only-signing-key-with-at-least-32-bytes",
        refresh_cookie_secure=True,
        rate_limit_storage_uri="redis://localhost:6379/0",
    )
    assert prod.trust_proxy_headers is True

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/ingest/events",
        "headers": [
            (b"cf-connecting-ip", b"198.51.100.42"),
            (b"x-forwarded-for", b"203.0.113.9, 10.0.0.1"),
        ],
        "client": ("10.0.0.2", 50000),
    }
    request = Request(scope)
    monkeypatch.setattr("app.core.limiter.get_settings", lambda: prod)
    assert client_ip_key(request) == "198.51.100.42"

    waf_path = (
        Path(__file__).resolve().parents[2]
        / "deploy"
        / "cloudflare"
        / "edge-waf-rules.json"
    )
    waf_config = json.loads(waf_path.read_text(encoding="utf-8"))
    assert waf_config["tls"]["ssl_mode"] == "strict"
    assert waf_config["tls"]["min_tls_version"] == "1.2"
    assert waf_config["cache_rules"][0]["cache"] is False
    assert len(waf_config["waf_custom_rules"]) >= 3
    assert waf_config["rate_limiting_rules"][0]["requests_per_period"] == 120
