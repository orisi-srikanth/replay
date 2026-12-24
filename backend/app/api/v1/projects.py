from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.core.limiter import limiter
from app.models.project import Project
from app.models.user import User
from app.schemas.project import (
    ProjectCreate,
    ProjectCreated,
    ProjectKeyStatus,
    ProjectRead,
    ProjectUpdate,
)
from app.schemas.replay import ProjectAnalytics, SessionDetail, SessionSummary
from app.services.project_service import (
    ProjectKeyGenerationError,
    ProjectNotFoundError,
    ProjectKeyUnavailableError,
    create_project,
    delete_project,
    get_owned_project,
    list_projects,
    rotate_project_key,
    reveal_project_key,
    update_project,
)
from app.services.replay_service import (
    delete_project_session,
    get_project_analytics,
    get_project_session,
    list_project_sessions,
)

router = APIRouter()


def _owned_project_or_404(
    db: Session,
    *,
    user: User,
    project_id: UUID,
) -> Project:
    try:
        return get_owned_project(db, user_id=user.id, project_id=project_id)
    except ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "project_not_found", "message": "Project not found."},
        ) from exc


@router.post(
    "",
    response_model=ProjectCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Create a project and issue its project key",
    description="The generated project key is returned and also encrypted at rest for owner-only retrieval.",
)
@limiter.limit("30/minute")
def create(
    request: Request,
    payload: ProjectCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ProjectCreated:
    try:
        project, raw_key = create_project(db, user_id=current_user.id, payload=payload)
    except ProjectKeyGenerationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "key_generation_unavailable", "message": "Could not issue a project key. Please retry."},
        ) from exc
    return ProjectCreated(
        **ProjectRead.model_validate(project).model_dump(),
        project_key=raw_key,
    )


@router.get("", response_model=list[ProjectRead], summary="List the current user's projects")
def list_current_user_projects(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Project]:
    return list_projects(db, user_id=current_user.id)


@router.get(
    "/{project_id}/key",
    response_model=ProjectKeyStatus,
    summary="Get project-key status and reveal the owner's current key",
)
def get_key_status(
    project_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ProjectKeyStatus:
    project = _owned_project_or_404(db, user=current_user, project_id=project_id)
    project_key: str | None = None
    message = "The current public project key is available to its owner."
    try:
        project_key = reveal_project_key(project)
    except ProjectKeyUnavailableError:
        message = "This project key was created before plaintext public keys. Rotate it to issue a new key."
    return ProjectKeyStatus(
        project_id=project.id,
        key_prefix=project.project_key_prefix,
        is_active=project.is_active,
        key_rotated_at=project.key_rotated_at,
        key_available=project_key is not None,
        message=message,
        project_key=project_key,
    )


@router.post(
    "/{project_id}/key/rotate",
    response_model=ProjectCreated,
    summary="Rotate a project key",
    description="The previous key is invalidated, encrypted key storage is replaced, and the new key is returned.",
)
@limiter.limit("10/minute")
def rotate_key(
    project_id: UUID,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ProjectCreated:
    project = _owned_project_or_404(db, user=current_user, project_id=project_id)
    try:
        project, raw_key = rotate_project_key(db, project=project)
    except ProjectKeyGenerationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "key_generation_unavailable", "message": "Could not issue a project key. Please retry."},
        ) from exc
    return ProjectCreated(
        **ProjectRead.model_validate(project).model_dump(),
        project_key=raw_key,
    )


@router.get("/{project_id}", response_model=ProjectRead, summary="Get a project")
def get_project(
    project_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Project:
    return _owned_project_or_404(db, user=current_user, project_id=project_id)


@router.get(
    "/{project_id}/analytics",
    response_model=ProjectAnalytics,
    summary="Get project-scoped replay analytics",
)
def project_analytics(
    project_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ProjectAnalytics:
    _owned_project_or_404(db, user=current_user, project_id=project_id)
    return get_project_analytics(db, project_id=project_id)


@router.get(
    "/{project_id}/sessions",
    response_model=list[SessionSummary],
    summary="List sessions recorded for a project",
)
def project_sessions(
    project_id: UUID,
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[SessionSummary]:
    _owned_project_or_404(db, user=current_user, project_id=project_id)
    return list_project_sessions(db, project_id=project_id, limit=limit)


@router.get(
    "/{project_id}/sessions/{session_id}",
    response_model=SessionDetail,
    summary="Get a page of session details and chronologically ordered replay events",
)
def project_session(
    project_id: UUID,
    session_id: UUID,
    limit: int = Query(default=1000, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SessionDetail:
    _owned_project_or_404(db, user=current_user, project_id=project_id)
    session = get_project_session(
        db,
        project_id=project_id,
        session_id=session_id,
        limit=limit,
        offset=offset,
    )
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "session_not_found", "message": "Session not found."},
        )
    return session


@router.delete(
    "/{project_id}/sessions/{session_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a recorded session and its replay events",
)
def remove_project_session(
    project_id: UUID,
    session_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    _owned_project_or_404(db, user=current_user, project_id=project_id)
    deleted = delete_project_session(
        db,
        project_id=project_id,
        session_id=session_id,
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "session_not_found", "message": "Session not found."},
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{project_id}", response_model=ProjectRead, summary="Update a project")
def patch_project(
    project_id: UUID,
    payload: ProjectUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Project:
    project = _owned_project_or_404(db, user=current_user, project_id=project_id)
    return update_project(db, project=project, payload=payload)


@router.delete(
    "/{project_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a project",
)
def remove_project(
    project_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    project = _owned_project_or_404(db, user=current_user, project_id=project_id)
    delete_project(db, project=project)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
