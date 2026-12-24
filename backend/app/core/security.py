import hashlib
import secrets
import string
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import jwt
from pwdlib import PasswordHash

from app.core.config import Settings

password_hasher = PasswordHash.recommended()
PROJECT_KEY_ALPHABET = string.ascii_uppercase + string.digits


def hash_password(password: str) -> str:
    return password_hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return password_hasher.verify(password, password_hash)


def create_access_token(user_id: UUID, settings: Settings) -> str:
    now = datetime.now(UTC)
    expires_at = now + timedelta(minutes=settings.access_token_ttl_minutes)
    payload = {
        "sub": str(user_id),
        "type": "access",
        "iat": now,
        "exp": expires_at,
        "jti": str(uuid4()),
    }
    return jwt.encode(
        payload,
        settings.jwt_secret_key.get_secret_value(),
        algorithm=settings.jwt_algorithm,
    )


def generate_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def generate_project_key() -> str:
    leading_letter = secrets.choice(string.ascii_uppercase)
    random_middle = "".join(secrets.choice(PROJECT_KEY_ALPHABET) for _ in range(22))
    trailing_digit = secrets.choice(string.digits)
    return f"bc_live_{leading_letter}{random_middle}{trailing_digit}"
