"""Persist encrypted project keys for owner-only retrieval.

Revision ID: 0004_encrypt_project_keys
Revises: 0003_add_replay_events
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0004_encrypt_project_keys"
down_revision: Union[str, None] = "0003_add_replay_events"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("project_key_encrypted", sa.String(length=512), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("projects", "project_key_encrypted")
