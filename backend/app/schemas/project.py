from datetime import datetime
from enum import Enum
from uuid import UUID

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)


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

    @field_validator("website_name")
    @classmethod
    def normalize_website_name(cls, value: str) -> str:
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("Website name cannot be blank.")
        return normalized


class ProjectUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    website_name: str | None = Field(default=None, min_length=1, max_length=200)
    website_url: AnyHttpUrl | None = Field(default=None, max_length=2048)
    industry: Industry | None = None

    @field_validator("website_name")
    @classmethod
    def normalize_website_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("Website name cannot be blank.")
        return normalized

    @model_validator(mode="after")
    def require_update_field(self) -> "ProjectUpdate":
        if not any(
            getattr(self, field) is not None
            for field in ("website_name", "website_url", "industry")
        ):
            raise ValueError("At least one project field must be provided.")
        return self


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    website_name: str
    website_url: str
    industry: Industry
    is_active: bool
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
