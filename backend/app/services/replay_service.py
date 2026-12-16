from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from app.models.replay_event import ReplayEvent
from app.models.replay_session_metadata import ReplaySessionMetadata
from app.schemas.replay import (
    MetadataBreakdown,
    PageViews,
    ProjectAnalytics,
    RecordedEvent,
    SessionDetail,
    SessionSummary,
    SessionTrend,
)

FRUSTRATION_EVENT_TYPES = {
    "rage_click",
    "dead_click",
    "javascript_error",
    "unhandled_rejection",
}
LIFECYCLE_EVENT_TYPES = {
    "recording_started",
    "recording_heartbeat",
    "recording_ended",
    "recording_failed",
}
RECORDING_FRESHNESS_WINDOW = timedelta(seconds=90)


def _session_rows(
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
            session_id,
            _as_utc(started_at),
            _as_utc(ended_at),
            int(total_event_count or 0),
            int(scroll_event_count or 0),
        )
        for (
            session_id,
            started_at,
            ended_at,
            total_event_count,
            scroll_event_count,
        ) in db.execute(statement).all()
    ]


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _summaries(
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
    recording_statuses = _recording_statuses(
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
        for event in session_events:
            data = event.payload
            if event.event_type == "page_view":
                candidate = data.get("page_url")
                if isinstance(candidate, str):
                    page_url = candidate
            elif event.event_type.startswith("rrweb:"):
                candidate = data.get("page_url")
                if isinstance(candidate, str):
                    page_url = page_url or candidate
            elif event.event_type == "click":
                click_count += 1
            elif event.event_type == "scroll":
                value = data.get("max_depth_percent", data.get("depth_percent", 0))
                if isinstance(value, (int, float)):
                    scroll_depth = max(scroll_depth, min(100, max(0, int(value))))
            if event.event_type in FRUSTRATION_EVENT_TYPES:
                frustration_events += 1
        metadata = metadata_by_session.get(session_id)
        summaries[session_id] = SessionSummary(
            session_id=session_id,
            started_at=started_at,
            duration_seconds=max(0.0, (ended_at - started_at).total_seconds()),
            page_url=page_url,
            click_count=click_count,
            scroll_event_count=scroll_event_count,
            scroll_depth_percent=scroll_depth,
            frustration_events=frustration_events,
            total_event_count=total_event_count,
            recording_status=recording_statuses.get(session_id, "Interrupted"),
            device_category=metadata.device_category if metadata else "Unknown",
            browser_name=metadata.browser_name if metadata else "Unknown",
            browser_version=metadata.browser_version if metadata else "Unknown",
            os_name=metadata.os_name if metadata else "Unknown",
            os_version=metadata.os_version if metadata else "Unknown",
        )
    return summaries


def _recording_statuses(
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
            (_as_utc(value) for value in (started_at, heartbeat_at) if value is not None),
            default=None,
        )
        ended_at = _as_utc(ended_at) if ended_at is not None else None
        failed_at = _as_utc(failed_at) if failed_at is not None else None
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


def list_project_sessions(
    db: Session,
    *,
    project_id: UUID,
    limit: int = 100,
) -> list[SessionSummary]:
    rows = _session_rows(db, project_id=project_id, limit=limit)
    recent_rows = rows[:limit]
    summaries = _summaries(db, project_id=project_id, rows=recent_rows)
    return [summaries[row[0]] for row in recent_rows]


def get_project_session(
    db: Session,
    *,
    project_id: UUID,
    session_id: UUID,
    limit: int = 1000,
    offset: int = 0,
) -> SessionDetail | None:
    rows = _session_rows(db, project_id=project_id, session_id=session_id)
    summaries = _summaries(db, project_id=project_id, rows=rows)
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
            data = _mask_rrweb_input_values(data)
        else:
            data = event.payload
        replay_events.append(
            RecordedEvent(
                timestamp=_as_utc(event.event_timestamp),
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


def _mask_rrweb_input_values(value: Any) -> Any:
    if isinstance(value, list):
        return [_mask_rrweb_input_values(item) for item in value]
    if not isinstance(value, dict):
        return value
    result: dict[str, Any] = {}
    for key, child in value.items():
        if key.lower() == "value":
            result[key] = ""
        else:
            result[key] = _mask_rrweb_input_values(child)
    if (
        result.get("type") == 3
        and isinstance(result.get("data"), dict)
        and isinstance(result["data"].get("source"), int)
        and result["data"]["source"] == 5
    ):
        payload = result["data"].get("payload")
        if isinstance(payload, dict) and "text" in payload:
            payload["text"] = ""
    return result


def _metadata_breakdown(
    db: Session,
    *,
    project_id: UUID,
    name_column: Any,
    version_column: Any | None = None,
) -> list[MetadataBreakdown]:
    name = func.coalesce(name_column, "Unknown")
    selected_columns = [name]
    grouped_columns = [name]
    if version_column is not None:
        version = func.coalesce(version_column, "Unknown")
        selected_columns.append(version)
        grouped_columns.append(version)
    statement = (
        select(
            *selected_columns,
            func.count(func.distinct(ReplayEvent.session_id)),
        )
        .select_from(ReplayEvent)
        .outerjoin(
            ReplaySessionMetadata,
            and_(
                ReplaySessionMetadata.project_id == ReplayEvent.project_id,
                ReplaySessionMetadata.session_id == ReplayEvent.session_id,
            ),
        )
        .where(ReplayEvent.project_id == project_id)
        .group_by(*grouped_columns)
        .order_by(*grouped_columns)
    )
    breakdown: list[MetadataBreakdown] = []
    for row in db.execute(statement).all():
        if version_column is None:
            row_name, count = row
            row_version = None
        else:
            row_name, row_version, count = row
        breakdown.append(
            MetadataBreakdown(
                name=row_name,
                version=row_version,
                sessions=count,
            ),
        )
    return breakdown


def get_project_analytics(db: Session, *, project_id: UUID) -> ProjectAnalytics:
    rows = _session_rows(db, project_id=project_id)
    recent_rows = rows[:5]
    summaries = _summaries(db, project_id=project_id, rows=recent_rows)
    event_counts = dict(
        db.execute(
            select(ReplayEvent.event_type, func.count())
            .where(ReplayEvent.project_id == project_id)
            .group_by(ReplayEvent.event_type)
        ).all()
    )
    page_url = ReplayEvent.payload["page_url"].as_string()
    page_views = db.execute(
        select(
            page_url,
            func.count(),
        )
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.event_type == "page_view",
        )
        .group_by(page_url)
        .order_by(func.count().desc())
        .limit(10)
    ).all()
    trend_date = func.date(ReplayEvent.event_timestamp)
    trends = db.execute(
        select(
            trend_date,
            func.count(func.distinct(ReplayEvent.session_id)),
        )
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.event_type == "page_view",
        )
        .group_by(trend_date)
        .order_by(trend_date)
    ).all()
    scroll_rows = db.execute(
        select(
            ReplayEvent.session_id,
            func.max(
                func.coalesce(
                    ReplayEvent.payload["max_depth_percent"].as_integer(),
                    ReplayEvent.payload["depth_percent"].as_integer(),
                )
            ),
        )
        .where(
            ReplayEvent.project_id == project_id,
            ReplayEvent.event_type == "scroll",
        )
        .group_by(ReplayEvent.session_id)
    ).all()
    depths = [
        min(100, max(0, depth))
        for _, depth in scroll_rows
        if isinstance(depth, int)
    ]
    total_duration = sum(
        (ended_at - started_at).total_seconds()
        for _, started_at, ended_at, _, _ in rows
    )
    return ProjectAnalytics(
        total_sessions=len(rows),
        total_page_views=event_counts.get("page_view", 0),
        average_session_duration_seconds=(
            total_duration / len(rows) if rows else 0.0
        ),
        total_clicks=event_counts.get("click", 0),
        scroll_depth_percent=round(sum(depths) / len(depths)) if depths else 0,
        recent_sessions=[summaries[row[0]] for row in recent_rows],
        session_trends=[
            SessionTrend(date=str(day), sessions=count) for day, count in trends
        ],
        most_visited_pages=[
            PageViews(page_url=url, views=count)
            for url, count in page_views
            if isinstance(url, str)
        ],
        device_breakdown=_metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.device_category,
        ),
        browser_breakdown=_metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.browser_name,
            version_column=ReplaySessionMetadata.browser_version,
        ),
        operating_system_breakdown=_metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.os_name,
            version_column=ReplaySessionMetadata.os_version,
        ),
    )
