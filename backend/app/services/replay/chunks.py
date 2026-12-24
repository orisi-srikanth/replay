import json
from datetime import UTC
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.models.replay_event import ReplayEvent
from app.models.replay_event_chunk import ReplayEventChunk
from app.schemas.ingest import IngestEventChunk

MAX_ASSEMBLED_PAYLOAD_BYTES = 5_000_000


def _dialect_insert(db: Session, model: Any, values: Any) -> Any:
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        return postgresql_insert(model).values(values)
    if dialect == "sqlite":
        return sqlite_insert(model).values(values)
    raise RuntimeError(f"Replay ingestion does not support {dialect}.")


def store_events(
    db: Session,
    *,
    rows: list[dict[str, Any]],
) -> int:
    if not rows:
        return 0
    statement = _dialect_insert(db, ReplayEvent, rows).on_conflict_do_nothing(
        index_elements=["project_id", "session_id", "event_id"],
    )
    result = db.execute(statement)
    return result.rowcount or 0


def store_and_assemble_chunks(
    db: Session,
    *,
    project_id: UUID,
    session_id: UUID,
    chunks: list[IngestEventChunk],
) -> int:
    if not chunks:
        return 0
    chunk_rows = [
        {
            "project_id": project_id,
            "session_id": session_id,
            "event_id": chunk.event_id,
            "chunk_index": chunk.chunk_index,
            "total_chunks": chunk.total_chunks,
            "event_type": chunk.event_type,
            "event_timestamp": chunk.timestamp.astimezone(UTC),
            "payload_chunk": chunk.payload_chunk,
        }
        for chunk in chunks
    ]
    statement = _dialect_insert(db, ReplayEventChunk, chunk_rows).on_conflict_do_nothing(
        index_elements=["project_id", "session_id", "event_id", "chunk_index"],
    )
    result = db.execute(statement)
    accepted_chunks = result.rowcount or 0

    touched_events = {
        chunk.event_id: (chunk.total_chunks, chunk.event_type, chunk.timestamp.astimezone(UTC))
        for chunk in chunks
    }
    assembled_rows: list[dict[str, Any]] = []
    assembled_event_ids: list[UUID] = []
    for event_id, (total_chunks, event_type, event_timestamp) in touched_events.items():
        stored = db.scalars(
            select(ReplayEventChunk)
            .where(
                ReplayEventChunk.project_id == project_id,
                ReplayEventChunk.session_id == session_id,
                ReplayEventChunk.event_id == event_id,
            )
            .order_by(ReplayEventChunk.chunk_index)
        ).all()
        if len(stored) < total_chunks:
            continue
        indices = [row.chunk_index for row in stored]
        if indices != list(range(total_chunks)):
            continue
        combined = "".join(row.payload_chunk for row in stored)
        if len(combined.encode("utf-8")) > MAX_ASSEMBLED_PAYLOAD_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail={
                    "code": "assembled_event_too_large",
                    "message": "The reassembled event payload exceeds the 5 MB limit.",
                },
            )
        try:
            payload = json.loads(combined)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "invalid_chunked_event",
                    "message": "The reassembled event chunks do not form valid JSON.",
                },
            ) from exc
        if not isinstance(payload, dict):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "invalid_chunked_event",
                    "message": "Reassembled event payloads must be JSON objects.",
                },
            )
        assembled_rows.append(
            {
                "project_id": project_id,
                "session_id": session_id,
                "event_id": event_id,
                "event_type": event_type,
                "event_timestamp": event_timestamp,
                "payload": payload,
            }
        )
        assembled_event_ids.append(event_id)

    if assembled_rows:
        store_events(db, rows=assembled_rows)
        db.execute(
            delete(ReplayEventChunk).where(
                ReplayEventChunk.project_id == project_id,
                ReplayEventChunk.session_id == session_id,
                ReplayEventChunk.event_id.in_(assembled_event_ids),
            )
        )
    return accepted_chunks
