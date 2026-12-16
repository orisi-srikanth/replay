from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.models.replay_event import ReplayEvent
from app.models.replay_session_metadata import ReplaySessionMetadata
from app.schemas.replay import (
    MetadataBreakdown,
    PageViews,
    ProjectAnalytics,
    SessionTrend,
)
from app.services.replay.sessions import session_rows, session_summaries


def metadata_breakdown(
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
    rows = session_rows(db, project_id=project_id)
    recent_rows = rows[:5]
    summaries = session_summaries(db, project_id=project_id, rows=recent_rows)
    event_counts = dict(
        db.execute(
            select(ReplayEvent.event_type, func.count())
            .where(ReplayEvent.project_id == project_id)
            .group_by(ReplayEvent.event_type)
        ).all()
    )
    # Reuse one JSON extraction expression so PostgreSQL matches SELECT and GROUP BY.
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
        device_breakdown=metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.device_category,
        ),
        browser_breakdown=metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.browser_name,
            version_column=ReplaySessionMetadata.browser_version,
        ),
        operating_system_breakdown=metadata_breakdown(
            db,
            project_id=project_id,
            name_column=ReplaySessionMetadata.os_name,
            version_column=ReplaySessionMetadata.os_version,
        ),
    )
