"""Add persistent replay event storage.

Revision ID: 0003_add_replay_events
Revises: 0002_align_postgres_schema
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0003_add_replay_events"
down_revision: Union[str, None] = "0002_align_postgres_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "replay_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("session_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_type", sa.String(length=80), nullable=False),
        sa.Column("event_timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "payload",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
        ),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_replay_events_project_id_projects",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_replay_events"),
        sa.UniqueConstraint(
            "project_id",
            "session_id",
            "event_id",
            name="uq_replay_events_project_session_event",
        ),
    )
    op.create_index(
        "ix_replay_events_project_session",
        "replay_events",
        ["project_id", "session_id"],
        unique=False,
    )
    op.create_index(
        "ix_replay_events_project_timestamp",
        "replay_events",
        ["project_id", "event_timestamp"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_replay_events_project_timestamp", table_name="replay_events")
    op.drop_index("ix_replay_events_project_session", table_name="replay_events")
    op.drop_table("replay_events")
