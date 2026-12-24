from __future__ import annotations

from uuid import UUID

from sqlalchemy import ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import Uuid

from app.core.database import Base


class ReplaySessionMetadata(Base):
    __tablename__ = "replay_session_metadata"
    __table_args__ = (
        Index(
            "ix_replay_session_metadata_project_user",
            "project_id",
            "pseudonymous_user_id",
        ),
    )

    project_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("projects.id", ondelete="CASCADE"),
        primary_key=True,
    )
    session_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    pseudonymous_user_id: Mapped[str | None] = mapped_column(
        String(128),
        nullable=True,
    )
    device_category: Mapped[str] = mapped_column(String(16), nullable=False)
    browser_name: Mapped[str] = mapped_column(String(32), nullable=False)
    browser_version: Mapped[str] = mapped_column(String(20), nullable=False)
    os_name: Mapped[str] = mapped_column(String(32), nullable=False)
    os_version: Mapped[str] = mapped_column(String(20), nullable=False)
