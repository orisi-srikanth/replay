from datetime import datetime
from enum import Enum
from typing import Literal
from uuid import UUID

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.core.origins import normalize_allowed_origins

MaskingMode = Literal["strict", "inputs", "off"]

_PROJECT_UPDATE_FIELDS = (
    "website_name",
    "website_url",
    "industry",
    "allowed_origins",
    "enabled",
    "sample_rate",
    "require_consent",
    "masking_mode",
    "mask_selectors",
    "block_selectors",
    "phi",
    "retention_days",
)


def _normalize_selectors(value: list[str] | None, *, max_items: int = 50) -> list[str] | None:
    if value is None:
        return None
    normalized: list[str] = []
    seen: set[str] = set()
    for raw in value:
        item = raw.strip()
        if not item:
            continue
        if len(item) > 200:
            raise ValueError("Each CSS selector must be 200 characters or fewer.")
        if item not in seen:
            seen.add(item)
            normalized.append(item)
    if len(normalized) > max_items:
        raise ValueError(f"At most {max_items} CSS selectors are allowed.")
    return normalized


class Industry(str, Enum):
    TECHNOLOGY = "Technology"
    HEALTHCARE = "Healthcare"
    FINANCE = "Finance & Banking"
    ECOMMERCE = "E-commerce & Retail"
    EDUCATION = "Education"
    MANUFACTURING = "Manufacturing"
    MEDIA = "Media & Entertainment"
    TRAVEL = "Travel & Hospitality"
    REAL_ESTATE = "Real Estate"
    OTHER = "Other"


class ProjectCreate(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "examples": [
                {
                    "website_name": "Example Store",
                    "website_url": "https://example.com",
                    "industry": "E-commerce & Retail",
                }
            ]
        },
    )

    website_name: str = Field(min_length=1, max_length=200)
    website_url: AnyHttpUrl = Field(max_length=2048)
    industry: Industry
    allowed_origins: list[str] | None = Field(default=None, max_length=20)

    @field_validator("website_name")
    @classmethod
    def normalize_website_name(cls, value: str) -> str:
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("Website name cannot be blank.")
        return normalized

    @field_validator("allowed_origins")
    @classmethod
    def validate_allowed_origins(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return normalize_allowed_origins(value)


class ProjectUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    website_name: str | None = Field(default=None, min_length=1, max_length=200)
    website_url: AnyHttpUrl | None = Field(default=None, max_length=2048)
    industry: Industry | None = None
    allowed_origins: list[str] | None = Field(default=None, max_length=20)
    enabled: bool | None = None
    sample_rate: int | None = Field(default=None, ge=0, le=100)
    require_consent: bool | None = None
    masking_mode: MaskingMode | None = None
    mask_selectors: list[str] | None = Field(default=None, max_length=50)
    block_selectors: list[str] | None = Field(default=None, max_length=50)
    phi: bool | None = None
    retention_days: int | None = Field(default=None, ge=1, le=365)

    @field_validator("website_name")
    @classmethod
    def normalize_website_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("Website name cannot be blank.")
        return normalized

    @field_validator("allowed_origins")
    @classmethod
    def validate_allowed_origins(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        normalized = normalize_allowed_origins(value)
        if not normalized:
            raise ValueError("At least one valid allowed origin is required.")
        return normalized

    @field_validator("mask_selectors", "block_selectors")
    @classmethod
    def validate_selectors(cls, value: list[str] | None) -> list[str] | None:
        return _normalize_selectors(value)

    @model_validator(mode="after")
    def require_update_field(self) -> "ProjectUpdate":
        if not any(
            getattr(self, field) is not None
            for field in _PROJECT_UPDATE_FIELDS
        ):
            raise ValueError("At least one project field must be provided.")
        return self


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    website_name: str
    website_url: str
    allowed_origins: list[str] = Field(default_factory=list)
    industry: Industry
    is_active: bool
    enabled: bool = True
    sample_rate: int = 100
    require_consent: bool = False
    masking_mode: str = "strict"
    mask_selectors: list[str] = Field(default_factory=list)
    block_selectors: list[str] = Field(default_factory=list)
    phi: bool = True
    retention_days: int = 30
    project_key_prefix: str
    created_at: datetime
    updated_at: datetime
    key_rotated_at: datetime | None


class ProjectCreated(ProjectRead):
    project_key: str = Field(description="Encrypted at rest and retrievable by the authenticated owner.")


class ProjectKeyStatus(BaseModel):
    project_id: UUID
    key_prefix: str
    is_active: bool
    key_rotated_at: datetime | None
    key_available: bool = False
    message: str = "The current key is retrievable by the authenticated owner."
    project_key: str | None = None
