from collections import defaultdict
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import case, delete, func, select
from sqlalchemy.orm import Session

from app.models.replay_event import ReplayEvent
from app.models.replay_event_chunk import ReplayEventChunk
from app.models.replay_session_metadata import ReplaySessionMetadata
from app.schemas.replay import RecordedEvent, SessionDetail, SessionSummary
from app.services.replay.constants import (
    FRUSTRATION_EVENT_TYPES,
    FRUSTRATION_WEIGHTS,
    LIFECYCLE_EVENT_TYPES,
    RECORDING_FRESHNESS_WINDOW,
    as_utc,
    mask_rrweb_input_values,
)


def session_rows(
    db: Session,
    *,
    project_id: UUID,
    session_id: UUID | None = None,
    limit: int | None = None,
) -> list[tuple[UUID, datetime, datetime, int, int]]:
    statement = (
        select(
            ReplayEvent.session_id,
            func.min(ReplayEvent.event_timestamp),
            func.max(ReplayEvent.event_timestamp),
            func.sum(
                case(
                    (ReplayEvent.event_type.not_in(LIFECYCLE_EVENT_TYPES), 1),
                    else_=0,
                ),
            ),
            func.sum(case((ReplayEvent.event_type == "scroll", 1), else_=0)),
        )
        .where(ReplayEvent.project_id == project_id)
        .group_by(ReplayEvent.session_id)
        .order_by(func.max(ReplayEvent.event_timestamp).desc())
    )
    if session_id is not None:
        statement = statement.where(ReplayEvent.session_id == session_id)
    if limit is not None:
        statement = statement.limit(limit)
    return [
        (
            row_session_id,
            as_utc(started_at),
            as_utc(ended_at),
            int(total_event_count or 0),
            int(scroll_event_count or 0),
        )
        for (
            row_session_id,
            started_at,
            ended_at,
            total_event_count,
            scroll_event_count,
        ) in db.execute(statement).all()
    ]


def recording_statuses(
    db: Session,
    *,
    project_id: UUID,
    session_ids: list[UUID],
) -> dict[UUID, str]:
    if not session_ids:
        return {}
    statement = (
        select(
            ReplayEvent.session_id,
            func.max(
                case(
                    (ReplayEvent.event_type == "recording_started", ReplayEvent.event_timestamp),
                ),
            ),
            func.max(
                case(
                    (ReplayEvent.event_type == "recording_heartbeat", ReplayEvent.event_timestamp),
                ),
            ),
            func.max(
                case(
                    (ReplayEvent.event_type == "recording_ended", ReplayEvent.event_timestamp),
                ),
            ),
            func.max(
                case(
                    (ReplayEvent.event_type == "recording_failed", ReplayEvent.event_timestamp),
                ),
            ),
        )
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.session_id.in_(session_ids),
            ReplayEvent.event_type.in_(LIFECYCLE_EVENT_TYPES),
        )
        .group_by(ReplayEvent.session_id)
    )
    now = datetime.now(UTC)
    statuses: dict[UUID, str] = {}
    for session_id, started_at, heartbeat_at, ended_at, failed_at in db.execute(statement):
        active_at = max(
            (as_utc(value) for value in (started_at, heartbeat_at) if value is not None),
            default=None,
        )
        ended_at = as_utc(ended_at) if ended_at is not None else None
        failed_at = as_utc(failed_at) if failed_at is not None else None
        if failed_at is not None and (active_at is None or failed_at >= active_at) and (
            ended_at is None or failed_at >= ended_at
        ):
            status = "Failed"
        elif ended_at is not None and (active_at is None or ended_at >= active_at):
            status = "Completed"
        elif active_at is not None and now - active_at <= RECORDING_FRESHNESS_WINDOW:
            status = "Recording"
        else:
            status = "Interrupted"
        statuses[session_id] = status
    return statuses


def session_summaries(
    db: Session,
    *,
    project_id: UUID,
    rows: list[tuple[UUID, datetime, datetime, int, int]],
) -> dict[UUID, SessionSummary]:
    if not rows:
        return {}
    session_ids = [row[0] for row in rows]
    events = db.scalars(
        select(ReplayEvent)
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.session_id.in_(session_ids),
            ReplayEvent.event_type.not_like("rrweb:%"),
            ReplayEvent.event_type.not_in(LIFECYCLE_EVENT_TYPES),
        )
        .order_by(ReplayEvent.event_timestamp)
    ).all()
    events_by_session: dict[UUID, list[ReplayEvent]] = defaultdict(list)
    for event in events:
        events_by_session[event.session_id].append(event)
    metadata_rows = db.scalars(
        select(ReplaySessionMetadata).where(
            ReplaySessionMetadata.project_id == project_id,
            ReplaySessionMetadata.session_id.in_(session_ids),
        ),
    ).all()
    metadata_by_session = {metadata.session_id: metadata for metadata in metadata_rows}
    statuses = recording_statuses(
        db,
        project_id=project_id,
        session_ids=session_ids,
    )

    summaries: dict[UUID, SessionSummary] = {}
    for session_id, started_at, ended_at, total_event_count, scroll_event_count in rows:
        session_events = events_by_session[session_id]
        page_url: str | None = None
        click_count = 0
        scroll_depth = 0
        frustration_events = 0
        weighted_frustration = 0.0
        active_ms_total = 0.0
        for event in session_events:
            data = event.payload
            if event.event_type == "page_view":
                candidate = data.get("page_url")
                if isinstance(candidate, str):
                    page_url = candidate
            elif event.event_type == "click":
                click_count += 1
            elif event.event_type == "scroll":
                value = data.get("max_depth_percent", data.get("depth_percent", 0))
                if isinstance(value, (int, float)):
                    scroll_depth = max(scroll_depth, min(100, max(0, int(value))))
            elif event.event_type == "engagement":
                active_ms = data.get("active_ms", data.get("session_active_ms"))
                if isinstance(active_ms, (int, float)) and active_ms > 0:
                    active_ms_total = max(active_ms_total, float(active_ms))
            if event.event_type in FRUSTRATION_EVENT_TYPES:
                frustration_events += 1
            if event.event_type in FRUSTRATION_WEIGHTS:
                weighted_frustration += FRUSTRATION_WEIGHTS[event.event_type]
        duration_seconds = max(0.0, (ended_at - started_at).total_seconds())
        active_minutes = max(
            (active_ms_total / 60_000.0) if active_ms_total > 0 else (duration_seconds / 60.0),
            1.0,
        )
        frustration_score = round(weighted_frustration / active_minutes, 2)
        metadata = metadata_by_session.get(session_id)
        summaries[session_id] = SessionSummary(
            session_id=session_id,
            pseudonymous_user_id=metadata.pseudonymous_user_id if metadata else None,
            started_at=started_at,
            duration_seconds=duration_seconds,
            page_url=page_url,
            click_count=click_count,
            scroll_event_count=scroll_event_count,
            scroll_depth_percent=scroll_depth,
            frustration_events=frustration_events,
            frustration_score=frustration_score,
            total_event_count=total_event_count,
            recording_status=statuses.get(session_id, "Interrupted"),
            device_category=metadata.device_category if metadata else "Unknown",
            browser_name=metadata.browser_name if metadata else "Unknown",
            browser_version=metadata.browser_version if metadata else "Unknown",
            os_name=metadata.os_name if metadata else "Unknown",
            os_version=metadata.os_version if metadata else "Unknown",
        )
    return summaries


def list_project_sessions(
    db: Session,
    *,
    project_id: UUID,
    limit: int = 100,
) -> list[SessionSummary]:
    rows = session_rows(db, project_id=project_id, limit=limit)
    recent_rows = rows[:limit]
    summaries = session_summaries(db, project_id=project_id, rows=recent_rows)
    return [summaries[row[0]] for row in recent_rows]


def get_project_session(
    db: Session,
    *,
    project_id: UUID,
    session_id: UUID,
    limit: int = 1000,
    offset: int = 0,
) -> SessionDetail | None:
    rows = session_rows(db, project_id=project_id, session_id=session_id)
    summaries = session_summaries(db, project_id=project_id, rows=rows)
    summary = summaries.get(session_id)
    if summary is None:
        return None

    events = db.scalars(
        select(ReplayEvent)
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.session_id == session_id,
            ReplayEvent.event_type.not_in(LIFECYCLE_EVENT_TYPES),
        )
        .order_by(ReplayEvent.event_timestamp, ReplayEvent.event_id)
        .offset(offset)
        .limit(limit)
    ).all()
    replay_events: list[RecordedEvent] = []
    for event in events:
        if event.event_type.startswith("rrweb:"):
            rrweb_event = event.payload.get("event")
            data = rrweb_event if isinstance(rrweb_event, dict) else event.payload
            data = mask_rrweb_input_values(data)
        else:
            data = event.payload
        replay_events.append(
            RecordedEvent(
                timestamp=as_utc(event.event_timestamp),
                event_type=event.event_type,
                data=data,
            )
        )
    return SessionDetail(
        **summary.model_dump(),
        events=replay_events,
        event_offset=offset,
        has_more_events=offset + len(replay_events) < summary.total_event_count,
    )


def delete_project_session(
    db: Session,
    *,
    project_id: UUID,
    session_id: UUID,
) -> bool:
    deleted_metadata = db.execute(
        delete(ReplaySessionMetadata).where(
            ReplaySessionMetadata.project_id == project_id,
            ReplaySessionMetadata.session_id == session_id,
        )
    ).rowcount or 0
    deleted_chunks = db.execute(
        delete(ReplayEventChunk).where(
            ReplayEventChunk.project_id == project_id,
            ReplayEventChunk.session_id == session_id,
        )
    ).rowcount or 0
    deleted_events = db.execute(
        delete(ReplayEvent).where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.session_id == session_id,
        )
    ).rowcount or 0
    if deleted_metadata == 0 and deleted_chunks == 0 and deleted_events == 0:
        return False
    db.commit()
    return True
