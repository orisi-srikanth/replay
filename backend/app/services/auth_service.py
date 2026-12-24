from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import (
    generate_refresh_token,
    hash_password,
    hash_secret,
    verify_password,
)
from app.models.refresh_token import RefreshToken
from app.models.user import User


class DuplicateEmailError(Exception):
    pass


class InvalidCredentialsError(Exception):
    pass


class InvalidRefreshTokenError(Exception):
    pass


class ExpiredRefreshTokenError(InvalidRefreshTokenError):
    pass


class RefreshTokenReuseError(InvalidRefreshTokenError):
    pass


def register_user(
    db: Session,
    *,
    full_name: str,
    email: str,
    password: str,
) -> User:
    user = User(
        full_name=full_name,
        email=email,
        password_hash=hash_password(password),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        constraint_name = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if (
            constraint_name == "uq_users_email"
            or "uq_users_email" in str(exc.orig)
            or "users.email" in str(exc.orig)
        ):
            raise DuplicateEmailError from exc
        raise
    db.refresh(user)
    return user


def authenticate_user(db: Session, *, email: str, password: str) -> User:
    user = db.scalar(select(User).where(User.email == email))
    if (
        user is None
        or not user.is_active
        or not verify_password(password, user.password_hash)
    ):
        raise InvalidCredentialsError
    return user


def create_refresh_session(
    db: Session,
    *,
    user_id: UUID,
    settings: Settings,
    remember_me: bool,
) -> tuple[str, datetime, int]:
    lifetime_days = (
        settings.remember_refresh_token_ttl_days
        if remember_me
        else settings.refresh_token_ttl_days
    )
    expires_at = datetime.now(UTC) + timedelta(days=lifetime_days)
    raw_token = generate_refresh_token()
    record = RefreshToken(
        user_id=user_id,
        family_id=uuid4(),
        token_hash=hash_secret(raw_token),
        expires_at=expires_at,
        ttl_days=lifetime_days,
    )
    db.add(record)
    db.commit()
    max_age = lifetime_days * 24 * 60 * 60
    return raw_token, expires_at, max_age


def _revoke_token_family(db: Session, family_id: UUID, now: datetime) -> None:
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.family_id == family_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )


def rotate_refresh_session(
    db: Session,
    *,
    raw_token: str,
    settings: Settings,
) -> tuple[User, str, datetime, int]:
    now = datetime.now(UTC)
    record = db.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == hash_secret(raw_token))
        .with_for_update()
    )
    if record is None:
        raise InvalidRefreshTokenError

    if record.revoked_at is not None:
        _revoke_token_family(db, record.family_id, now)
        db.commit()
        raise RefreshTokenReuseError

    expires_at = record.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at <= now:
        record.revoked_at = now
        db.commit()
        raise ExpiredRefreshTokenError

    user = db.get(User, record.user_id)
    if user is None or not user.is_active:
        _revoke_token_family(db, record.family_id, now)
        db.commit()
        raise InvalidRefreshTokenError

    record.revoked_at = now
    new_raw_token = generate_refresh_token()
    lifetime_days = record.ttl_days
    new_expires_at = now + timedelta(days=lifetime_days)
    db.add(
        RefreshToken(
            user_id=user.id,
            family_id=record.family_id,
            token_hash=hash_secret(new_raw_token),
            expires_at=new_expires_at,
            ttl_days=lifetime_days,
        )
    )
    db.commit()
    return user, new_raw_token, new_expires_at, lifetime_days * 24 * 60 * 60


def revoke_refresh_session(
    db: Session,
    *,
    raw_token: str,
    user_id: UUID,
) -> None:
    record = db.scalar(
        select(RefreshToken)
        .where(
            RefreshToken.token_hash == hash_secret(raw_token),
            RefreshToken.user_id == user_id,
        )
        .with_for_update()
    )
    if record is None or record.revoked_at is not None:
        return
    record.revoked_at = datetime.now(UTC)
    db.commit()
