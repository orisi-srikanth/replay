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
    sample_rate = 100 if project.sample_rate is None else project.sample_rate
    masking_mode = (
        project.masking_mode
        if project.masking_mode in {"strict", "inputs", "off"}
        else "strict"
    )
    return SdkConfigResponse(
        enabled=bool(project.is_active and project.enabled),
        sampleRate=max(0.0, min(1.0, sample_rate / 100.0)),
        requireConsent=bool(project.require_consent),
        maskingMode=masking_mode,
        maskAllInputs=masking_mode != "off",
        maskSelectors=list(project.mask_selectors or []),
        phi=bool(project.phi),
        blockedSelectors=list(project.block_selectors or []),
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
