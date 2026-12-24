from fastapi import Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.config import get_settings


def client_ip_key(request: Request) -> str:
    settings = get_settings()
    if settings.trust_proxy_headers:
        cf_ip = request.headers.get("cf-connecting-ip", "").strip()
        if cf_ip:
            return cf_ip
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            first_hop = forwarded.split(",")[0].strip()
            if first_hop:
                return first_hop
    return get_remote_address(request)


settings = get_settings()
limiter = Limiter(
    key_func=client_ip_key,
    storage_uri=settings.rate_limit_storage_uri,
)
