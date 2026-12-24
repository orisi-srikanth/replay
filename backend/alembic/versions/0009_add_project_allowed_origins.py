# Add allowed_origins list to projects and backfill from website_url.

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from app.core.origins import normalize_origin

revision: str = "0009_add_project_allowed_origins"
down_revision: Union[str, None] = "0008_add_replay_event_chunks"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column(
            "allowed_origins",
            postgresql.JSONB().with_variant(sa.JSON(), "sqlite"),
            nullable=False,
            server_default=sa.text("'[]'"),
        ),
    )

    bind = op.get_bind()
    projects_table = sa.table(
        "projects",
        sa.column("id"),
        sa.column("website_url", sa.Text()),
        sa.column(
            "allowed_origins",
            postgresql.JSONB().with_variant(sa.JSON(), "sqlite"),
        ),
    )
    rows = bind.execute(
        sa.select(projects_table.c.id, projects_table.c.website_url)
    ).all()
    for project_id, website_url in rows:
        origin = normalize_origin(website_url or "")
        origins = [origin] if origin is not None else []
        bind.execute(
            projects_table.update()
            .where(projects_table.c.id == project_id)
            .values(allowed_origins=origins)
        )


def downgrade() -> None:
    op.drop_column("projects", "allowed_origins")
