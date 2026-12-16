import hashlib
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.database import SessionLocal
from app.models.project import Project
from app.models.replay_event import ReplayEvent
PASSWORD = "correct-horse-battery"
PROJECT_BODY = {
    "website_name": "Example Store",
    "website_url": "https://example.com",
    "industry": "E-commerce & Retail",
}


def create_user(client: TestClient, email: str) -> str:
    signup = client.post(
        "/api/v1/auth/signup",
        json={
            "full_name": "Project Owner",
            "email": email,
            "password": PASSWORD,
        },
    )
    assert signup.status_code == 201
    login = client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": PASSWORD},
    )
    assert login.status_code == 200
    return login.json()["access_token"]


def auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_project_key_is_encrypted_and_retrievable_only_by_its_owner(client: TestClient) -> None:
    token = create_user(client, "owner@example.com")
    headers = auth_header(token)
    first = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers)
    second = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Second Site"},
        headers=headers,
    )

    assert first.status_code == 201
    assert second.status_code == 201
    first_key = first.json()["project_key"]
    second_key = second.json()["project_key"]
    assert first_key.startswith("bc_live_")
    assert any(character.isalpha() for character in first_key[8:])
    assert any(character.isdigit() for character in first_key[8:])
    assert first_key != second_key
    assert "project_key_hash" not in first.json()
    with SessionLocal() as db:
        stored_project = db.scalar(
            select(Project).where(Project.id == UUID(first.json()["id"]))
        )
    assert stored_project is not None
    assert stored_project.project_key_hash == hashlib.sha256(
        first_key.encode("utf-8")
    ).hexdigest()
    assert stored_project.project_key_hash != first_key
    assert stored_project.project_key_encrypted is not None
    assert first_key not in stored_project.project_key_encrypted
    listed = client.get("/api/v1/projects", headers=headers)
    assert listed.status_code == 200
    assert len(listed.json()) == 2
    assert all("project_key" not in project for project in listed.json())

    project_id = first.json()["id"]
    project = client.get(f"/api/v1/projects/{project_id}", headers=headers)
    assert project.status_code == 200
    assert "project_key" not in project.json()

    key_status = client.get(f"/api/v1/projects/{project_id}/key", headers=headers)
    assert key_status.status_code == 200
    assert key_status.json()["key_available"] is True
    assert key_status.json()["project_key"] == first_key

    rotated = client.post(
        f"/api/v1/projects/{project_id}/key/rotate",
        headers=headers,
    )
    assert rotated.status_code == 200
    assert rotated.json()["project_key"] != first_key
    assert rotated.json()["project_key"] != second_key
    current_key = client.get(
        f"/api/v1/projects/{project_id}/key",
        headers=headers,
    )
    assert current_key.json()["project_key"] == rotated.json()["project_key"]
    rejected_old_key = client.post(
        "/api/v1/ingest/events",
        json={
            "project_key": first_key,
            "session_id": str(uuid4()),
            "events": [{
                "event_id": str(uuid4()),
                "timestamp": "2026-12-15T12:00:00Z",
                "event_type": "page_view",
                "data": {"page_url": "https://example.com"},
            }],
        },
        headers={"Origin": "https://example.com"},
    )
    assert rejected_old_key.status_code == 401


def test_key_collision_retries_generation(client: TestClient, monkeypatch) -> None:
    token = create_user(client, "collision@example.com")
    headers = auth_header(token)
    first = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers)
    first_key = first.json()["project_key"]
    replacements = iter([first_key, "bc_live_B" + "Z" * 21 + "2"])

    monkeypatch.setattr(
        "app.services.project_service.generate_project_key",
        lambda: next(replacements),
    )
    second = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Retry Site"},
        headers=headers,
    )

    assert second.status_code == 201
    assert second.json()["project_key"] != first_key
    rotated_replacements = iter(
        [second.json()["project_key"], "bc_live_C" + "Y" * 22 + "3"]
    )
    monkeypatch.setattr(
        "app.services.project_service.generate_project_key",
        lambda: next(rotated_replacements),
    )
    rotated = client.post(
        f"/api/v1/projects/{first.json()['id']}/key/rotate",
        headers=headers,
    )

    assert rotated.status_code == 200
    assert rotated.json()["project_key"] not in {
        first_key,
        second.json()["project_key"],
    }


def test_only_owner_can_read_update_rotate_or_delete_project(client: TestClient) -> None:
    owner_token = create_user(client, "owner@example.com")
    other_token = create_user(client, "other@example.com")
    created = client.post(
        "/api/v1/projects",
        json=PROJECT_BODY,
        headers=auth_header(owner_token),
    )
    project_id = created.json()["id"]
    other_headers = auth_header(other_token)

    get_response = client.get(f"/api/v1/projects/{project_id}", headers=other_headers)
    patch_response = client.patch(
        f"/api/v1/projects/{project_id}",
        json={"website_name": "Stolen"},
        headers=other_headers,
    )
    key_response = client.get(
        f"/api/v1/projects/{project_id}/key",
        headers=other_headers,
    )
    rotate_response = client.post(
        f"/api/v1/projects/{project_id}/key/rotate",
        headers=other_headers,
    )
    delete_response = client.delete(
        f"/api/v1/projects/{project_id}",
        headers=other_headers,
    )

    assert [response.status_code for response in (
        get_response,
        patch_response,
        key_response,
        rotate_response,
        delete_response,
    )] == [404, 404, 404, 404, 404]

    still_exists = client.get(
        f"/api/v1/projects/{project_id}",
        headers=auth_header(owner_token),
    )
    assert still_exists.status_code == 200


def test_project_update_and_delete(client: TestClient) -> None:
    token = create_user(client, "manage@example.com")
    headers = auth_header(token)
    created = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers)
    project_id = created.json()["id"]

    updated = client.patch(
        f"/api/v1/projects/{project_id}",
        json={
            "website_name": "Updated Store",
            "website_url": "https://updated.example.com",
            "industry": "Technology",
        },
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["website_name"] == "Updated Store"
    assert updated.json()["industry"] == "Technology"

    deleted = client.delete(f"/api/v1/projects/{project_id}", headers=headers)
    assert deleted.status_code == 204
    assert client.get(f"/api/v1/projects/{project_id}", headers=headers).status_code == 404
    assert client.get(f"/api/v1/projects/{project_id}/key", headers=headers).status_code == 404


def test_project_delete_cascades_only_its_replay_events(client: TestClient) -> None:
    token = create_user(client, "cascade@example.com")
    headers = auth_header(token)
    first = client.post("/api/v1/projects", json=PROJECT_BODY, headers=headers)
    second = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_name": "Unrelated Site"},
        headers=headers,
    )
    first_project_id = UUID(first.json()["id"])
    second_project_id = UUID(second.json()["id"])

    for project in (first.json(), second.json()):
        batch = {
            "project_key": project["project_key"],
            "session_id": str(uuid4()),
            "events": [{
                "event_id": str(uuid4()),
                "timestamp": "2026-12-15T12:00:00Z",
                "event_type": "rrweb:incremental",
                "data": {"type": 3},
            }],
        }
        ingested = client.post(
            "/api/v1/ingest/events",
            json=batch,
            headers={"Origin": "https://example.com"},
        )
        assert ingested.status_code == 202

    deleted = client.delete(
        f"/api/v1/projects/{first_project_id}",
        headers=headers,
    )
    assert deleted.status_code == 204

    with SessionLocal() as db:
        remaining_events = db.scalars(select(ReplayEvent)).all()
        remaining_projects = db.scalars(select(Project)).all()

    assert len(remaining_events) == 1
    assert remaining_events[0].project_id == second_project_id
    assert {project.id for project in remaining_projects} == {second_project_id}


def test_project_validation_and_authentication(client: TestClient) -> None:
    token = create_user(client, "validation@example.com")
    invalid_url = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "website_url": "javascript:alert(1)"},
        headers=auth_header(token),
    )
    missing_auth = client.post("/api/v1/projects", json=PROJECT_BODY)
    client_supplied_key = client.post(
        "/api/v1/projects",
        json={**PROJECT_BODY, "project_key": "client-generated-key"},
        headers=auth_header(token),
    )

    assert invalid_url.status_code == 422
    assert missing_auth.status_code == 401
    assert client_supplied_key.status_code == 422
