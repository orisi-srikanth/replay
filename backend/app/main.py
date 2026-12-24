from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse, Response
from starlette.middleware.base import RequestResponseEndpoint
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from slowapi.errors import RateLimitExceeded

from app.api.v1.config import get_sdk_config_response
from app.api.v1.ingest import handle_ingest_batch, handle_sdk_error
from app.api.v1.router import api_router
from app.core.config import get_settings
from app.core.database import engine, get_db
from app.core.limiter import limiter
from app.schemas.ingest import IngestBatch, IngestResult, SdkConfigResponse, SdkErrorResult

settings = get_settings()


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    application.state.shutting_down = False
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except SQLAlchemyError as exc:
        raise RuntimeError(
            "Could not connect to the configured database during startup. "
            "Verify PostgreSQL is running and DATABASE_URL is correct."
        ) from exc
    yield
    application.state.shutting_down = True
    engine.dispose()


app = FastAPI(
    title="Brightcone.ai Replay API",
    description=(
        "Project management, analytics, session replay, and authentication APIs. "
        "Project keys are encrypted at rest and retrievable by their authenticated owner."
    ),
    version="1.0.0",
    openapi_url="/openapi.json",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)
app.state.limiter = limiter
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

PUBLIC_SDK_EXACT_PATHS = {
    "/api/v1/ingest/events",
    "/api/v1/ingest/beacon",
    "/api/v1/ingest/sdk-errors",
    "/v1/ingest",
    "/v1/beacon",
    "/v1/sdk-errors",
}
PUBLIC_SDK_PREFIXES = (
    "/api/v1/config/",
    "/v1/config/",
)


def _is_public_sdk_path(path: str) -> bool:
    return path in PUBLIC_SDK_EXACT_PATHS or path.startswith(PUBLIC_SDK_PREFIXES)


@app.middleware("http")
async def ingestion_cors(
    request: Request,
    call_next: RequestResponseEndpoint,
) -> Response:
    if not _is_public_sdk_path(request.url.path):
        return await call_next(request)
    if request.method == "OPTIONS":
        allow_methods = (
            "GET, OPTIONS"
            if request.url.path.startswith(PUBLIC_SDK_PREFIXES)
            else "POST, OPTIONS"
        )
        return Response(
            status_code=204,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": allow_methods,
                "Access-Control-Allow-Headers": "Content-Type, Content-Encoding",
                "Access-Control-Max-Age": "600",
            },
        )
    response = await call_next(request)
    response.headers["Access-Control-Allow-Origin"] = "*"
    if "Access-Control-Allow-Credentials" in response.headers:
        del response.headers["Access-Control-Allow-Credentials"]
    return response


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    return JSONResponse(
        status_code=429,
        content={
            "detail": {
                "code": "rate_limit_exceeded",
                "message": "Too many requests. Please try again later.",
            }
        },
        headers={"Retry-After": "60"},
    )


@app.exception_handler(RequestValidationError)
async def request_validation_handler(
    request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    errors = [
        {
            "location": list(error["loc"]),
            "message": error["msg"],
            "type": error["type"],
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={
            "detail": {
                "code": "validation_error",
                "message": "Request validation failed.",
                "errors": errors,
            }
        },
    )


@app.get("/health", tags=["Health"], summary="Check API availability")
def health(db: Session = Depends(get_db)) -> dict[str, str]:
    db.execute(text("SELECT 1"))
    return {"status": "ok"}


@app.get("/livez", tags=["Health"], summary="Collector process liveness check")
def livez() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/healthz", tags=["Health"], summary="Collector process liveness check")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/readyz", tags=["Health"], summary="Collector load balancer readiness check")
def readyz(request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    if getattr(request.app.state, "shutting_down", False):
        return JSONResponse(status_code=503, content={"status": "shutting_down"})
    try:
        db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content={"status": "database_unavailable"})
    return JSONResponse(status_code=200, content={"status": "ready"})


app.include_router(api_router, prefix="/api/v1")


@app.get(
    "/v1/config/{project_key}",
    response_model=SdkConfigResponse,
    tags=["SDK config"],
    summary="Fetch public SDK remote configuration",
)
def v1_sdk_config(
    project_key: str,
    response: Response,
    db: Session = Depends(get_db),
) -> SdkConfigResponse:
    return get_sdk_config_response(project_key, response, db)


@app.post(
    "/v1/ingest",
    response_model=IngestResult,
    status_code=202,
    tags=["Session ingestion"],
    summary="Ingest a batch of replay events",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
                }
            },
        }
    },
)
@limiter.limit("120/minute")
async def v1_ingest(
    request: Request,
    db: Session = Depends(get_db),
) -> IngestResult:
    return await handle_ingest_batch(request, db)


@app.post(
    "/v1/beacon",
    response_model=IngestResult,
    status_code=202,
    tags=["Session ingestion"],
    summary="Ingest a sendBeacon batch of replay events",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
                },
                "text/plain": {
                    "schema": {"$ref": "#/components/schemas/IngestBatch"},
                },
            },
        }
    },
)
@limiter.limit("120/minute")
async def v1_beacon(
    request: Request,
    db: Session = Depends(get_db),
) -> IngestResult:
    return await handle_ingest_batch(request, db)


@app.post(
    "/v1/sdk-errors",
    response_model=SdkErrorResult,
    status_code=202,
    tags=["Session ingestion"],
    summary="Report an internal SDK crash or error",
)
@limiter.limit("60/minute")
async def v1_sdk_errors(request: Request) -> SdkErrorResult:
    return await handle_sdk_error(request)


def custom_openapi() -> dict[str, Any]:
    if app.openapi_schema:
        return app.openapi_schema
    openapi_schema = get_openapi(
        title=app.title,
        version=app.version,
        description=app.description,
        openapi_version=app.openapi_version,
        routes=app.routes,
    )
    ingest_schema = IngestBatch.model_json_schema(
        ref_template="#/components/schemas/{model}"
    )
    defs = ingest_schema.pop("$defs", {})
    schemas = openapi_schema.setdefault("components", {}).setdefault("schemas", {})
    for name, definition in defs.items():
        schemas.setdefault(name, definition)
    schemas.setdefault("IngestBatch", ingest_schema)
    app.openapi_schema = openapi_schema
    return app.openapi_schema


app.openapi = custom_openapi  # type: ignore[method-assign]
