import json
from datetime import UTC
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.limiter import limiter
from app.core.security import hash_secret
from app.models.project import Project
from app.models.replay_event import ReplayEvent
from app.models.replay_session_metadata import ReplaySessionMetadata
from app.schemas.ingest import IngestBatch, IngestResult

router = APIRouter()
MAX_INGEST_BODY_BYTES = 1_000_000


def _origin_parts(value: str) -> tuple[str, str, int | None] | None:
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return None
    if parsed.scheme not in {"http", "https"} or not hostname:
        return None
    default_port = 443 if parsed.scheme == "https" else 80
    return parsed.scheme.lower(), hostname.lower(), port or default_port


def _origin_matches_project(origin: str | None, website_url: str) -> bool:
    if not origin:
        return False
    origin_parts = _origin_parts(origin)
    website_parts = _origin_parts(website_url)
    return origin_parts is not None and origin_parts == website_parts


async def _read_limited_body(request: Request) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_INGEST_BODY_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail={
                    "code": "event_batch_too_large",
                    "message": "The event batch exceeds the 1 MB limit.",
                },
            )
    return bytes(body)


def _validation_details(exc: ValidationError) -> list[dict[str, Any]]:
    return [
        {
            "location": list(error["loc"]),
            "message": error["msg"],
            "type": error["type"],
        }
        for error in exc.errors()
    ]


@router.post(
    "/events",
    response_model=IngestResult,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Ingest a batch of replay events",
    description=(
        "Validates the public project key and website origin, then stores "
        "replay events idempotently."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": IngestBatch.model_json_schema(),
                }
            },
        }
    },
)
@limiter.limit("120/minute")
async def ingest_events(
    request: Request,
    db: Session = Depends(get_db),
) -> IngestResult:
    raw_body = await _read_limited_body(request)
    try:
        decoded_body = json.loads(raw_body)
        batch = IngestBatch.model_validate(decoded_body)
    except (json.JSONDecodeError, UnicodeDecodeError, ValidationError) as exc:
        errors = _validation_details(exc) if isinstance(exc, ValidationError) else []
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "invalid_event_batch",
                "message": "The event batch is invalid.",
                "errors": errors,
            },
        ) from exc

    project = db.scalar(
        select(Project).where(
            Project.project_key_hash == hash_secret(batch.project_key),
            Project.is_active.is_(True),
        )
    )
    if project is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "code": "invalid_project_key",
                "message": "The project key is invalid or inactive.",
            },
        )
    if not _origin_matches_project(request.headers.get("origin"), project.website_url):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "origin_not_allowed",
                "message": "The request origin does not match this project website.",
            },
        )

    rows = [
        {
            "project_id": project.id,
            "session_id": batch.session_id,
            "event_id": event.event_id,
            "event_type": event.event_type,
            "event_timestamp": event.timestamp.astimezone(UTC),
            "payload": event.data,
        }
        for event in batch.events
    ]
    dialect = db.get_bind().dialect.name
    if batch.session_metadata is not None:
        metadata_row = {
            "project_id": project.id,
            "session_id": batch.session_id,
            **batch.session_metadata.model_dump(),
        }
        if dialect == "postgresql":
            metadata_statement = postgresql_insert(ReplaySessionMetadata).values(
                metadata_row,
            )
        elif dialect == "sqlite":
            metadata_statement = sqlite_insert(ReplaySessionMetadata).values(
                metadata_row,
            )
        else:
            raise RuntimeError(f"Replay session metadata does not support {dialect}.")
        db.execute(
            metadata_statement.on_conflict_do_nothing(
                index_elements=["project_id", "session_id"],
            ),
        )
    if dialect == "postgresql":
        statement = postgresql_insert(ReplayEvent).values(rows)
    elif dialect == "sqlite":
        statement = sqlite_insert(ReplayEvent).values(rows)
    else:
        raise RuntimeError(f"Replay event ingestion does not support {dialect}.")
    statement = statement.on_conflict_do_nothing(
        index_elements=["project_id", "session_id", "event_id"],
    )
    result = db.execute(statement)
    db.commit()
    return IngestResult(
        accepted=result.rowcount or 0,
        received=len(batch.events),
    )
