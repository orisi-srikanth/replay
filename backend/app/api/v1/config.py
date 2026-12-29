from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.models.project import Project
from app.schemas.ingest import SdkConfigResponse

router = APIRouter()
CONFIG_CACHE_MAX_AGE_SECONDS = 300


def get_sdk_config_response(
    project_key: str,
    response: Response,
    db: Session,
) -> SdkConfigResponse:
    project = db.scalar(
        select(Project).where(Project.project_key == project_key.strip())
    )
    if project is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "project_not_found",
                "message": "No project matches this project key.",
            },
        )
    response.headers["Cache-Control"] = f"public, max-age={CONFIG_CACHE_MAX_AGE_SECONDS}"
    return SdkConfigResponse(
        enabled=bool(project.is_active and project.enabled),
        sampleRate=max(0.0, min(1.0, (project.sample_rate if project.sample_rate is not None else 100) / 100.0)),
        requireConsent=bool(project.require_consent),
        maskingMode=project.masking_mode or "strict",
        maskAllInputs=project.masking_mode != "off",
        maskSelectors=list(project.mask_selectors or []),
        blockedSelectors=list(project.block_selectors or []),
        phi=bool(project.phi),
    )


@router.get(
    "/{project_key}",
    response_model=SdkConfigResponse,
    summary="Fetch public SDK remote configuration",
    description="Returns safe, cacheable SDK configuration for the given project key.",
)
def get_project_sdk_config(
    project_key: str,
    response: Response,
    db: Session = Depends(get_db),
) -> SdkConfigResponse:
    return get_sdk_config_response(project_key, response, db)
