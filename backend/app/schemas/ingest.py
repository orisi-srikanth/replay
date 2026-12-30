from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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


class IngestEventChunk(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    timestamp: datetime
    event_type: str = Field(min_length=1, max_length=80)
    chunk_index: int = Field(ge=0, le=500)
    total_chunks: int = Field(ge=1, le=500)
    payload_chunk: str = Field(min_length=1, max_length=400_000)

    @field_validator("timestamp")
    @classmethod
    def require_chunk_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Event timestamps must include a timezone.")
        return value

    @model_validator(mode="after")
    def check_chunk_bounds(self) -> "IngestEventChunk":
        if self.chunk_index >= self.total_chunks:
            raise ValueError("chunk_index must be smaller than total_chunks.")
        return self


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
    visitor_id: UUID | None = None
    page_seq: int | None = Field(default=None, ge=0)
    batch_seq: int | None = Field(default=None, ge=1)
    sdk_version: str | None = Field(default=None, min_length=1, max_length=32)
    client_ts: datetime | None = None
    pseudonymous_user_id: str | None = Field(default=None, min_length=1, max_length=128)
    session_metadata: SessionMetadata | None = None
    events: list[IngestEvent] = Field(default_factory=list, max_length=100)
    event_chunks: list[IngestEventChunk] = Field(default_factory=list, max_length=100)

    @field_validator("client_ts")
    @classmethod
    def require_client_ts_timezone(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("client_ts must include a timezone.")
        return value

    @field_validator("pseudonymous_user_id")
    @classmethod
    def reject_raw_email_identifier(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        if not trimmed:
            return None
        if "@" in trimmed:
            raise ValueError("pseudonymous_user_id must not contain an email address.")
        return trimmed

    @model_validator(mode="after")
    def require_events_or_chunks(self) -> "IngestBatch":
        if not self.events and not self.event_chunks:
            raise ValueError("Either events or event_chunks must be provided.")
        return self


class IngestResult(BaseModel):
    accepted: int
    received: int


class SdkConfigResponse(BaseModel):
    enabled: bool
    sampleRate: float = Field(default=1.0, ge=0.0, le=1.0)
    allowUpgrade: bool = True
    respectDnt: bool = True
    requireConsent: bool = False
    maskingMode: str = "strict"
    requireConsent: bool = False
    maskingMode: Literal["strict", "inputs", "off"] = "strict"
    maskAllInputs: bool = True
    blockedSelectors: list[str] = Field(default_factory=list)
    phi: bool = True
    networkMonitoring: bool = False
    webVitals: bool = False


class SdkErrorReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_key: str | None = Field(default=None, min_length=1, max_length=128)
    session_id: UUID | None = None
    sdk_version: str | None = Field(default=None, min_length=1, max_length=32)
    message: str = Field(min_length=1, max_length=1024)
    stack: str | None = Field(default=None, max_length=4096)
    url: str | None = Field(default=None, max_length=1024)
    context: dict[str, Any] = Field(default_factory=dict)


class SdkErrorResult(BaseModel):
    accepted: bool = True
