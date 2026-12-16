"""Index chronological session replay reads.

Revision ID: 0006_index_session_replay_order
Revises: 0005_add_replay_session_metadata
"""

from typing import Sequence, Union

from alembic import op

revision: str = "0006_index_session_replay_order"
down_revision: Union[str, None] = "0005_add_replay_session_metadata"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "ix_replay_events_project_session_timestamp",
        "replay_events",
        ["project_id", "session_id", "event_timestamp"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_replay_events_project_session_timestamp",
        table_name="replay_events",
    )
