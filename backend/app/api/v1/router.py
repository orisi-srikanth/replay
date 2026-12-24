from fastapi import APIRouter

from app.api.v1.auth import router as auth_router
from app.api.v1.config import router as config_router
from app.api.v1.ingest import router as ingest_router
from app.api.v1.projects import router as projects_router
from app.api.v1.users import router as users_router

api_router = APIRouter()
api_router.include_router(auth_router, prefix="/auth", tags=["Authentication"])
api_router.include_router(users_router, prefix="/users", tags=["Users"])
api_router.include_router(projects_router, prefix="/projects", tags=["Projects"])
api_router.include_router(ingest_router, prefix="/ingest", tags=["Session ingestion"])
api_router.include_router(config_router, prefix="/config", tags=["SDK config"])
