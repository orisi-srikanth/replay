from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.origins import normalize_origin
from app.core.security import generate_project_key
from app.models.project import Project
from app.schemas.project import ProjectCreate, ProjectUpdate

MAX_KEY_GENERATION_ATTEMPTS = 5


class ProjectNotFoundError(Exception):
    pass


class ProjectKeyGenerationError(Exception):
    pass


class ProjectKeyUnavailableError(Exception):
    pass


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
    website_url = str(payload.website_url)
    primary_origin = normalize_origin(website_url)
    if payload.allowed_origins:
        allowed_origins = list(payload.allowed_origins)
        if primary_origin and primary_origin not in allowed_origins:
            allowed_origins.insert(0, primary_origin)
    else:
        allowed_origins = [primary_origin] if primary_origin else []
    for _ in range(MAX_KEY_GENERATION_ATTEMPTS):
        raw_key = generate_project_key()
        project = Project(
            user_id=user_id,
            website_name=payload.website_name,
            website_url=website_url,
            allowed_origins=allowed_origins,
            industry=payload.industry.value,
            project_key=raw_key,
            project_key_prefix=raw_key[:12],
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
    if "website_url" in changes and "allowed_origins" not in changes:
        primary_origin = normalize_origin(project.website_url)
        existing_origins = list(project.allowed_origins or [])
        if primary_origin and primary_origin not in existing_origins:
            project.allowed_origins = [primary_origin, *existing_origins]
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
                project.project_key = raw_key
                project.project_key_prefix = raw_key[:12]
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
    if not project.project_key or not project.project_key.startswith("bc_"):
        raise ProjectKeyUnavailableError
    return project.project_key
