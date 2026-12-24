from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.limiter import limiter
from app.core.security import create_access_token
from app.models.user import User
from app.schemas.auth import LoginRequest, SignupRequest, TokenResponse
from app.schemas.user import UserRead
from app.services.auth_service import (
    DuplicateEmailError,
    ExpiredRefreshTokenError,
    InvalidCredentialsError,
    InvalidRefreshTokenError,
    RefreshTokenReuseError,
    authenticate_user,
    create_refresh_session,
    register_user,
    rotate_refresh_session,
    revoke_refresh_session,
)

router = APIRouter()
REFRESH_COOKIE_PATH = "/api/v1/auth"


def _set_refresh_cookie(
    response: Response,
    *,
    token: str,
    max_age: int,
    settings: Settings,
) -> None:
    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=settings.refresh_cookie_secure,
        samesite=settings.refresh_cookie_samesite,
        path=REFRESH_COOKIE_PATH,
    )


def _clear_refresh_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        httponly=True,
        secure=settings.refresh_cookie_secure,
        samesite=settings.refresh_cookie_samesite,
        path=REFRESH_COOKIE_PATH,
    )


def _validate_origin(request: Request, settings: Settings) -> None:
    origin = request.headers.get("origin")
    if origin is not None and origin.rstrip("/") not in settings.cors_origins:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "origin_not_allowed", "message": "Request origin is not allowed."},
        )


@router.post(
    "/signup",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    summary="Register a user",
)
@limiter.limit(get_settings().auth_rate_limit)
def signup(
    request: Request,
    payload: SignupRequest,
    db: Session = Depends(get_db),
) -> User:
    try:
        return register_user(
            db,
            full_name=payload.full_name,
            email=str(payload.email),
            password=payload.password,
        )
    except DuplicateEmailError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "email_in_use", "message": "An account with this email already exists."},
        ) from exc


@router.post(
    "/login",
    response_model=TokenResponse,
    summary="Authenticate and issue access credentials",
)
@limiter.limit(get_settings().auth_rate_limit)
def login(
    request: Request,
    response: Response,
    payload: LoginRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> TokenResponse:
    try:
        user = authenticate_user(
            db,
            email=str(payload.email),
            password=payload.password,
        )
    except InvalidCredentialsError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "invalid_credentials", "message": "Email or password is incorrect."},
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    refresh_token, _, max_age = create_refresh_session(
        db,
        user_id=user.id,
        settings=settings,
        remember_me=payload.remember_me,
    )
    _set_refresh_cookie(
        response,
        token=refresh_token,
        max_age=max_age,
        settings=settings,
    )
    return TokenResponse(
        access_token=create_access_token(user.id, settings),
        expires_in=settings.access_token_ttl_minutes * 60,
        user=UserRead.model_validate(user),
    )


@router.post(
    "/refresh",
    response_model=TokenResponse,
    summary="Rotate the refresh token and issue a new access token",
)
@limiter.limit(get_settings().auth_rate_limit)
def refresh(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> TokenResponse:
    _validate_origin(request, settings)
    raw_token = request.cookies.get(settings.refresh_cookie_name)
    if raw_token is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "code": "missing_refresh_token",
                "message": "A valid refresh token is required.",
            },
        )
    try:
        user, rotated_token, _, max_age = rotate_refresh_session(
            db,
            raw_token=raw_token,
            settings=settings,
        )
    except InvalidRefreshTokenError as exc:
        _clear_refresh_cookie(response, settings)
        if isinstance(exc, RefreshTokenReuseError):
            code = "refresh_token_reused"
            message = "The refresh-token session was revoked after reuse."
        elif isinstance(exc, ExpiredRefreshTokenError):
            code = "expired_refresh_token"
            message = "Your refresh token has expired."
        else:
            code = "invalid_refresh_token"
            message = "A valid refresh token is required."
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": code, "message": message},
            headers=dict(response.headers),
        ) from exc

    _set_refresh_cookie(
        response,
        token=rotated_token,
        max_age=max_age,
        settings=settings,
    )
    return TokenResponse(
        access_token=create_access_token(user.id, settings),
        expires_in=settings.access_token_ttl_minutes * 60,
        user=UserRead.model_validate(user),
    )


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke the current refresh-token session",
)
def logout(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    _validate_origin(request, settings)
    raw_token = request.cookies.get(settings.refresh_cookie_name)
    if raw_token is not None:
        revoke_refresh_session(db, raw_token=raw_token, user_id=current_user.id)
    _clear_refresh_cookie(response, settings)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.get(
    "/me",
    response_model=UserRead,
    summary="Get the authenticated user",
)
def get_me(current_user: User = Depends(get_current_user)) -> User:
    return current_user
