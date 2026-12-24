# Align PostgreSQL schema with doc tables and switch project_key to plaintext.

import base64
import hashlib
import os
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy.dialects import postgresql
from sqlalchemy.types import Uuid

revision: str = "0010_doc_schema_public_key"
down_revision: Union[str, None] = "0009_add_project_allowed_origins"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _decrypt_legacy_key(encrypted_value: str, secret: str) -> str | None:
    try:
        derived = hashlib.sha256(
            b"brightcone-project-key-encryption-v1:" + secret.encode("utf-8")
        ).digest()
        raw = base64.urlsafe_b64decode(encrypted_value.encode("ascii"))
        return AESGCM(derived).decrypt(raw[:12], raw[12:], None).decode("utf-8")
    except (InvalidTag, ValueError, UnicodeDecodeError):
        return None


def upgrade() -> None:
    json_type = postgresql.JSONB().with_variant(sa.JSON(), "sqlite")

    # 1. Create doc tables (UUID keys to stay compatible with existing users & projects)
    op.create_table(
        "orgs",
        sa.Column("id", Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )

    op.create_table(
        "saved_segments",
        sa.Column("id", Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "project_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("filter", json_type, nullable=False, server_default=sa.text("'{}'")),
        sa.Column(
            "created_by",
            Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_saved_segments_project_id", "saved_segments", ["project_id"])

    op.create_table(
        "deletion_requests",
        sa.Column("id", Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "project_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("subject_type", sa.Text(), nullable=False),
        sa.Column("subject_id", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="pending"),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_deletion_requests_project_id",
        "deletion_requests",
        ["project_id"],
    )

    op.create_table(
        "audit_log",
        sa.Column("id", Uuid(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "org_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("orgs.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "actor_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("target", sa.Text(), nullable=True),
        sa.Column("meta", json_type, nullable=False, server_default=sa.text("'{}'")),
        sa.Column(
            "at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index("ix_audit_log_org_id", "audit_log", ["org_id"])
    op.create_index("ix_audit_log_at", "audit_log", ["at"])

    # 2. Add doc columns to users
    op.add_column(
        "users",
        sa.Column(
            "org_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("orgs.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "users",
        sa.Column("role", sa.Text(), nullable=False, server_default="owner"),
    )
    op.add_column("users", sa.Column("sso_subject", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_users_role",
        "users",
        "role IN ('owner','admin','member','viewer')",
    )

    # 3. Add doc columns to projects
    op.add_column(
        "projects",
        sa.Column(
            "org_id",
            Uuid(as_uuid=True),
            sa.ForeignKey("orgs.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "sample_rate",
            sa.SmallInteger(),
            nullable=False,
            server_default="100",
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "masking_mode",
            sa.Text(),
            nullable=False,
            server_default="strict",
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "mask_selectors",
            json_type,
            nullable=False,
            server_default=sa.text("'[]'"),
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "block_selectors",
            json_type,
            nullable=False,
            server_default=sa.text("'[]'"),
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "phi",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "require_consent",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )
    op.add_column(
        "projects",
        sa.Column(
            "retention_days",
            sa.SmallInteger(),
            nullable=False,
            server_default="30",
        ),
    )
    op.add_column(
        "projects",
        sa.Column("identify_secret", sa.LargeBinary(), nullable=True),
    )
    op.add_column(
        "projects",
        sa.Column(
            "enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
    )

    # 4. Decrypt existing project_key_encrypted values into plaintext project_key
    secret = (
        os.environ.get("PROJECT_KEY_ENCRYPTION_KEY", "").strip()
        or os.environ.get("JWT_SECRET_KEY", "").strip()
    )
    if secret:
        bind = op.get_bind()
        projects_table = sa.table(
            "projects",
            sa.column("id"),
            sa.column("project_key", sa.String(length=100)),
            sa.column("project_key_encrypted", sa.String(length=512)),
        )
        rows = bind.execute(
            sa.select(
                projects_table.c.id,
                projects_table.c.project_key_encrypted,
            )
        ).all()
        for project_id, encrypted_key in rows:
            if not encrypted_key:
                continue
            plaintext = _decrypt_legacy_key(encrypted_key, secret)
            if plaintext:
                bind.execute(
                    projects_table.update()
                    .where(projects_table.c.id == project_id)
                    .values(project_key=plaintext)
                )

    # 5. Drop legacy encrypted column
    op.drop_column("projects", "project_key_encrypted")


def downgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("project_key_encrypted", sa.String(length=512), nullable=True),
    )
    op.drop_column("projects", "enabled")
    op.drop_column("projects", "identify_secret")
    op.drop_column("projects", "retention_days")
    op.drop_column("projects", "require_consent")
    op.drop_column("projects", "phi")
    op.drop_column("projects", "block_selectors")
    op.drop_column("projects", "mask_selectors")
    op.drop_column("projects", "masking_mode")
    op.drop_column("projects", "sample_rate")
    op.drop_column("projects", "org_id")
    op.drop_constraint("ck_users_role", "users", type_="check")
    op.drop_column("users", "sso_subject")
    op.drop_column("users", "role")
    op.drop_column("users", "org_id")
    op.drop_index("ix_audit_log_at", table_name="audit_log")
    op.drop_index("ix_audit_log_org_id", table_name="audit_log")
    op.drop_table("audit_log")
    op.drop_index("ix_deletion_requests_project_id", table_name="deletion_requests")
    op.drop_table("deletion_requests")
    op.drop_index("ix_saved_segments_project_id", table_name="saved_segments")
    op.drop_table("saved_segments")
    op.drop_table("orgs")
