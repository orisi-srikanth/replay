from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel


class SessionSummary(BaseModel):
    session_id: UUID
    pseudonymous_user_id: str | None = None
    started_at: datetime
    duration_seconds: float
    page_url: str | None
    click_count: int
    scroll_event_count: int
    scroll_depth_percent: int
    frustration_events: int
    frustration_score: float = 0.0
    total_event_count: int
    recording_status: Literal["Recording", "Completed", "Interrupted", "Failed"]
    device_category: str = "Unknown"
    browser_name: str = "Unknown"
    browser_version: str = "Unknown"
    os_name: str = "Unknown"
    os_version: str = "Unknown"


class RecordedEvent(BaseModel):
    timestamp: datetime
    event_type: str
    data: dict[str, object]


class SessionDetail(SessionSummary):
    events: list[RecordedEvent]
    event_offset: int
    has_more_events: bool


class PageViews(BaseModel):
    page_url: str
    views: int


class SessionTrend(BaseModel):
    date: str
    sessions: int


class MetadataBreakdown(BaseModel):
    name: str
    version: str | None = None
    sessions: int


class ProjectAnalytics(BaseModel):
    total_sessions: int
    total_page_views: int
    average_session_duration_seconds: float
    total_clicks: int
    scroll_depth_percent: int
    recent_sessions: list[SessionSummary]
    session_trends: list[SessionTrend]
    most_visited_pages: list[PageViews]
    device_breakdown: list[MetadataBreakdown]
    browser_breakdown: list[MetadataBreakdown]
    operating_system_breakdown: list[MetadataBreakdown]
