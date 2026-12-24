# Add pseudonymous user identifier to replay session metadata.

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007_add_pseudonymous_user_id"
down_revision: Union[str, None] = "0006_index_session_replay_order"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "replay_session_metadata",
        sa.Column("pseudonymous_user_id", sa.String(length=128), nullable=True),
    )
    op.create_index(
        "ix_replay_session_metadata_project_user",
        "replay_session_metadata",
        ["project_id", "pseudonymous_user_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_replay_session_metadata_project_user",
        table_name="replay_session_metadata",
    )
    op.drop_column("replay_session_metadata", "pseudonymous_user_id")
