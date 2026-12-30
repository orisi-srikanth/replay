import json
import logging
import zlib
from datetime import UTC
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.limiter import limiter
from app.core.origins import origin_parts
from app.models.project import Project
from app.models.replay_session_metadata import ReplaySessionMetadata
from app.schemas.ingest import IngestBatch, IngestResult, SdkErrorReport, SdkErrorResult
from app.services.replay.chunks import store_and_assemble_chunks, store_events

logger = logging.getLogger(__name__)
router = APIRouter()
MAX_INGEST_BODY_BYTES = 1_000_000
MAX_DECOMPRESSED_BODY_BYTES = 5_000_000
MAX_SDK_ERROR_BODY_BYTES = 64_000
LOOPBACK_ORIGIN_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _origin_matches_entry(
    allowed_entry: str,
    incoming: tuple[str, str, int],
    *,
    allow_loopback_alias: bool,
) -> bool:
    candidate = origin_parts(allowed_entry)
    if candidate is None:
        return False
    if candidate == incoming:
        return True
    if not allow_loopback_alias:
        return False
    return (
        candidate[0] == incoming[0]
        and candidate[2] == incoming[2]
        and candidate[1] in LOOPBACK_ORIGIN_HOSTS
        and incoming[1] in LOOPBACK_ORIGIN_HOSTS
    )


def _origin_matches_project(origin: str | None, project: Project) -> bool:
    if not origin:
        return False
    incoming = origin_parts(origin)
    if incoming is None:
        return False
    allow_loopback_alias = get_settings().app_env != "production"
    allowed = project.allowed_origins or [project.website_url]
    return any(
        _origin_matches_entry(
            entry,
            incoming,
            allow_loopback_alias=allow_loopback_alias,
        )
        for entry in allowed
    )


async def _read_limited_body(
    request: Request,
    *,
    max_wire_bytes: int = MAX_INGEST_BODY_BYTES,
) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > max_wire_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail={
                    "code": "event_batch_too_large",
                    "message": "The request body exceeds the allowed size limit.",
                },
            )
    raw = bytes(body)
    encoding = request.headers.get("content-encoding", "").strip().lower()
    if encoding not in {"", "identity", "gzip"}:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail={
                "code": "unsupported_content_encoding",
                "message": "Only gzip or identity Content-Encoding is supported.",
            },
        )
    if encoding == "gzip":
        decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
        output = bytearray()
        try:
            for index in range(0, len(raw), 65_536):
                piece = decompressor.decompress(
                    raw[index : index + 65_536],
                    MAX_DECOMPRESSED_BODY_BYTES - len(output) + 1,
                )
                output.extend(piece)
                if len(output) > MAX_DECOMPRESSED_BODY_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail={
                            "code": "event_batch_too_large",
                            "message": "The decompressed event batch exceeds the 5 MB limit.",
                        },
                    )
            output.extend(
                decompressor.flush(MAX_DECOMPRESSED_BODY_BYTES - len(output) + 1),
            )
            if len(output) > MAX_DECOMPRESSED_BODY_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail={
                        "code": "event_batch_too_large",
                        "message": "The decompressed event batch exceeds the 5 MB limit.",
                    },
                )
        except zlib.error as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={
                    "code": "invalid_compressed_body",
                    "message": "The gzip event batch could not be decompressed.",
                },
            ) from exc
        return bytes(output)
    return raw


def _validation_details(exc: ValidationError) -> list[dict[str, Any]]:
    return [
        {
            "location": list(error["loc"]),
            "message": error["msg"],
            "type": error["type"],
        }
        for error in exc.errors()
    ]


async def handle_ingest_batch(
    request: Request,
    db: Session,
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
            Project.project_key == batch.project_key,
            Project.is_active.is_(True),
            Project.enabled.is_(True),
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
    if not _origin_matches_project(request.headers.get("origin"), project):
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
    if batch.session_metadata is not None or batch.pseudonymous_user_id is not None:
        metadata_values = (
            batch.session_metadata.model_dump()
            if batch.session_metadata is not None
            else {
                "device_category": "Unknown",
                "browser_name": "Unknown",
                "browser_version": "Unknown",
                "os_name": "Unknown",
                "os_version": "Unknown",
            }
        )
        metadata_row = {
            "project_id": project.id,
            "session_id": batch.session_id,
            "pseudonymous_user_id": batch.pseudonymous_user_id,
            **metadata_values,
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
        if batch.pseudonymous_user_id is not None:
            db.execute(
                update(ReplaySessionMetadata)
                .where(
                    ReplaySessionMetadata.project_id == project.id,
                    ReplaySessionMetadata.session_id == batch.session_id,
                    ReplaySessionMetadata.pseudonymous_user_id.is_(None),
                )
                .values(pseudonymous_user_id=batch.pseudonymous_user_id),
            )
    accepted_events = store_events(db, rows=rows)
    accepted_chunks = store_and_assemble_chunks(
        db,
        project_id=project.id,
        session_id=batch.session_id,
        chunks=batch.event_chunks,
    )
    db.commit()
    return IngestResult(
        accepted=accepted_events + accepted_chunks,
        received=len(batch.events) + len(batch.event_chunks),
    )


async def handle_sdk_error(request: Request) -> SdkErrorResult:
    raw_body = await _read_limited_body(
        request,
        max_wire_bytes=MAX_SDK_ERROR_BODY_BYTES,
    )
    try:
        report = SdkErrorReport.model_validate(json.loads(raw_body))
    except (json.JSONDecodeError, UnicodeDecodeError, ValidationError) as exc:
        errors = _validation_details(exc) if isinstance(exc, ValidationError) else []
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "invalid_sdk_error",
                "message": "The SDK error report is invalid.",
                "errors": errors,
            },
        ) from exc
    logger.warning(
        "sdk_error_report sdk_version=%s session_id=%s message=%s",
        report.sdk_version or "unknown",
        str(report.session_id) if report.session_id else "none",
        report.message[:256],
    )
    return SdkErrorResult(accepted=True)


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
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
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
    return await handle_ingest_batch(request, db)


@router.post(
    "/beacon",
    response_model=IngestResult,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Ingest a sendBeacon batch of replay events",
    description=(
        "Accepts text/plain or application/json sendBeacon payloads using the "
        "same validation and idempotent storage as /events."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
                },
                "text/plain": {
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
                },
            },
        }
    },
)
@limiter.limit("120/minute")
async def ingest_beacon(
    request: Request,
    db: Session = Depends(get_db),
) -> IngestResult:
    return await handle_ingest_batch(request, db)


@router.post(
    "/sdk-errors",
    response_model=SdkErrorResult,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Report an internal SDK crash or error",
)
@limiter.limit("60/minute")
async def report_sdk_error(request: Request) -> SdkErrorResult:
    return await handle_sdk_error(request)
