# Add replay_event_chunks staging table for chunked snapshot uploads.

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.types import Uuid

revision: str = "0008_add_replay_event_chunks"
down_revision: Union[str, None] = "0007_add_pseudonymous_user_id"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "replay_event_chunks",
        sa.Column("project_id", Uuid(as_uuid=True), nullable=False),
        sa.Column("session_id", Uuid(as_uuid=True), nullable=False),
        sa.Column("event_id", Uuid(as_uuid=True), nullable=False),
        sa.Column("chunk_index", sa.Integer(), nullable=False),
        sa.Column("total_chunks", sa.Integer(), nullable=False),
        sa.Column("event_type", sa.String(length=80), nullable=False),
        sa.Column("event_timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payload_chunk", sa.Text(), nullable=False),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "project_id",
            "session_id",
            "event_id",
            "chunk_index",
            name="pk_replay_event_chunks",
        ),
    )
    op.create_index(
        "ix_replay_event_chunks_received_at",
        "replay_event_chunks",
        ["received_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_replay_event_chunks_received_at",
        table_name="replay_event_chunks",
    )
    op.drop_table("replay_event_chunks")
