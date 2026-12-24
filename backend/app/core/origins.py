from urllib.parse import urlsplit


def origin_parts(value: str) -> tuple[str, str, int] | None:
    try:
        parsed = urlsplit(value.strip())
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return None
    if (
        parsed.scheme not in {"http", "https"}
        or not hostname
        or parsed.username is not None
        or parsed.password is not None
        or "*" in hostname
    ):
        return None
    default_port = 443 if parsed.scheme == "https" else 80
    return parsed.scheme.lower(), hostname.lower(), port or default_port


def normalize_origin(value: str) -> str | None:
    parts = origin_parts(value)
    if parts is None:
        return None
    scheme, hostname, port = parts
    default_port = 443 if scheme == "https" else 80
    host_display = f"[{hostname}]" if ":" in hostname else hostname
    if port == default_port:
        return f"{scheme}://{host_display}"
    return f"{scheme}://{host_display}:{port}"


def normalize_allowed_origins(values: list[str]) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for raw in values:
        item = raw.strip()
        if not item:
            continue
        origin = normalize_origin(item)
        if origin is None:
            raise ValueError(
                f"Invalid allowed origin: '{item}'. Use a valid HTTP/HTTPS origin without wildcards."
            )
        if origin not in seen:
            seen.add(origin)
            normalized.append(origin)
    return normalized
