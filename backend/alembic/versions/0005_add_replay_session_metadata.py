"""Store project-scoped replay session metadata.

Revision ID: 0005_add_replay_session_metadata
Revises: 0004_encrypt_project_keys
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.types import Uuid

revision: str = "0005_add_replay_session_metadata"
down_revision: Union[str, None] = "0004_encrypt_project_keys"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "replay_session_metadata",
        sa.Column("project_id", Uuid(as_uuid=True), nullable=False),
        sa.Column("session_id", Uuid(as_uuid=True), nullable=False),
        sa.Column("device_category", sa.String(length=16), nullable=False),
        sa.Column("browser_name", sa.String(length=32), nullable=False),
        sa.Column("browser_version", sa.String(length=20), nullable=False),
        sa.Column("os_name", sa.String(length=32), nullable=False),
        sa.Column("os_version", sa.String(length=20), nullable=False),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("project_id", "session_id"),
    )


def downgrade() -> None:
    op.drop_table("replay_session_metadata")
