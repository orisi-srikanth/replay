from datetime import UTC, datetime
from uuid import UUID

from cryptography.exceptions import InvalidTag
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import (
    decrypt_project_key,
    encrypt_project_key,
    generate_project_key,
    hash_secret,
)
from app.models.project import Project
from app.schemas.project import ProjectCreate, ProjectUpdate

MAX_KEY_GENERATION_ATTEMPTS = 5


class ProjectNotFoundError(Exception):
    pass


class ProjectKeyGenerationError(Exception):
    pass


class ProjectKeyUnavailableError(Exception):
    pass


def _project_key_encryption_secret() -> str:
    settings = get_settings()
    return (
        settings.project_key_encryption_key.get_secret_value()
        if settings.project_key_encryption_key
        else settings.jwt_secret_key.get_secret_value()
    )


def list_projects(db: Session, *, user_id: UUID) -> list[Project]:
    return list(
        db.scalars(
            select(Project)
            .where(Project.user_id == user_id)
            .order_by(Project.created_at.desc())
        )
    )


def get_owned_project(db: Session, *, user_id: UUID, project_id: UUID) -> Project:
    project = db.scalar(
        select(Project).where(
            Project.id == project_id,
            Project.user_id == user_id,
        )
    )
    if project is None:
        raise ProjectNotFoundError
    return project


def _is_project_key_collision(error: IntegrityError) -> bool:
    constraint_name = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
    if constraint_name == "uq_projects_project_key":
        return True
    return "projects.project_key" in str(error.orig)


def create_project(
    db: Session,
    *,
    user_id: UUID,
    payload: ProjectCreate,
) -> tuple[Project, str]:
    for _ in range(MAX_KEY_GENERATION_ATTEMPTS):
        raw_key = generate_project_key()
        project = Project(
            user_id=user_id,
            website_name=payload.website_name,
            website_url=str(payload.website_url),
            industry=payload.industry.value,
            project_key_hash=hash_secret(raw_key),
            project_key_prefix=raw_key[:12],
            project_key_encrypted=encrypt_project_key(
                raw_key,
                _project_key_encryption_secret(),
            ),
        )
        db.add(project)
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            if _is_project_key_collision(exc):
                continue
            raise
        db.commit()
        db.refresh(project)
        return project, raw_key
    raise ProjectKeyGenerationError


def update_project(
    db: Session,
    *,
    project: Project,
    payload: ProjectUpdate,
) -> Project:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    for field, value in changes.items():
        if field == "website_url":
            value = str(value)
        elif field == "industry":
            value = value.value
        setattr(project, field, value)
    db.commit()
    db.refresh(project)
    return project


def delete_project(db: Session, *, project: Project) -> None:
    db.delete(project)
    db.commit()


def rotate_project_key(db: Session, *, project: Project) -> tuple[Project, str]:
    for _ in range(MAX_KEY_GENERATION_ATTEMPTS):
        raw_key = generate_project_key()
        try:
            with db.begin_nested():
                project.project_key_hash = hash_secret(raw_key)
                project.project_key_prefix = raw_key[:12]
                project.project_key_encrypted = encrypt_project_key(
                    raw_key,
                    _project_key_encryption_secret(),
                )
                project.key_rotated_at = datetime.now(UTC)
                db.flush()
        except IntegrityError as exc:
            if _is_project_key_collision(exc):
                continue
            raise
        db.commit()
        db.refresh(project)
        return project, raw_key
    raise ProjectKeyGenerationError


def reveal_project_key(project: Project) -> str:
    if project.project_key_encrypted is None:
        raise ProjectKeyUnavailableError
    try:
        return decrypt_project_key(
            project.project_key_encrypted,
            _project_key_encryption_secret(),
        )
    except (InvalidTag, ValueError, UnicodeDecodeError) as exc:
        raise ProjectKeyUnavailableError from exc
