"""Align user and project columns with the PostgreSQL contract.

Revision ID: 0002_align_postgres_schema
Revises: 0001_initial
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_align_postgres_schema"
down_revision: Union[str, None] = "0001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        "users",
        "full_name",
        existing_type=sa.String(length=120),
        type_=sa.String(length=150),
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "email",
        existing_type=sa.String(length=320),
        type_=sa.String(length=255),
        existing_nullable=False,
    )
    op.alter_column(
        "projects",
        "website_name",
        existing_type=sa.String(length=160),
        type_=sa.String(length=200),
        existing_nullable=False,
    )
    op.alter_column(
        "projects",
        "website_url",
        existing_type=sa.String(length=2048),
        type_=sa.Text(),
        existing_nullable=False,
    )
    op.alter_column(
        "projects",
        "industry",
        existing_type=sa.String(length=64),
        type_=sa.String(length=100),
        existing_nullable=False,
    )
    op.drop_index("uq_projects_project_key_hash", table_name="projects")
    op.alter_column(
        "projects",
        "project_key_hash",
        new_column_name="project_key",
        existing_type=sa.String(length=64),
        type_=sa.String(length=100),
        existing_nullable=False,
    )
    op.create_index(
        "uq_projects_project_key",
        "projects",
        ["project_key"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_projects_project_key", table_name="projects")
    op.alter_column(
        "projects",
        "project_key",
        new_column_name="project_key_hash",
        existing_type=sa.String(length=100),
        type_=sa.String(length=64),
        existing_nullable=False,
    )
    op.create_index(
        "uq_projects_project_key_hash",
        "projects",
        ["project_key_hash"],
        unique=True,
    )
    op.alter_column(
        "projects",
        "industry",
        existing_type=sa.String(length=100),
        type_=sa.String(length=64),
        existing_nullable=False,
    )
    op.alter_column(
        "projects",
        "website_url",
        existing_type=sa.Text(),
        type_=sa.String(length=2048),
        existing_nullable=False,
    )
    op.alter_column(
        "projects",
        "website_name",
        existing_type=sa.String(length=200),
        type_=sa.String(length=160),
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "email",
        existing_type=sa.String(length=255),
        type_=sa.String(length=320),
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "full_name",
        existing_type=sa.String(length=150),
        type_=sa.String(length=120),
        existing_nullable=False,
    )
