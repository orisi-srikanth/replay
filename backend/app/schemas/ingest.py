from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class IngestEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    timestamp: datetime
    event_type: str = Field(min_length=1, max_length=80)
    data: dict[str, Any]

    @field_validator("timestamp")
    @classmethod
    def require_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Event timestamps must include a timezone.")
        return value


class SessionMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    device_category: Literal["Desktop", "Mobile", "Tablet", "Unknown"]
    browser_name: str = Field(min_length=1, max_length=32)
    browser_version: str = Field(min_length=1, max_length=20)
    os_name: str = Field(min_length=1, max_length=32)
    os_version: str = Field(min_length=1, max_length=20)


class IngestBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_key: str = Field(min_length=32, max_length=128)
    session_id: UUID
    session_metadata: SessionMetadata | None = None
    events: list[IngestEvent] = Field(min_length=1, max_length=100)


class IngestResult(BaseModel):
    accepted: int
    received: int
