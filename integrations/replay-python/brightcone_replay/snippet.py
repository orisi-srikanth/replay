# Script tag and pseudonymous identifier helpers for Python web apps.

import hashlib

DEFAULT_SDK_URL = "https://cdn.jsdelivr.net/gh/orisi-srikanth/session-replay-sdk@v1.0.0/dist/replay.js"


def _escape_js_single_quoted(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("'", "\\'")
        .replace("<", "\\x3c")
        .replace("\r", "\\r")
        .replace("\n", "\\n")
    )


def pseudonymize_user_id(raw_user_id: str | int) -> str:
    value = str(raw_user_id).strip()
    if not value:
        raise ValueError("raw_user_id must not be empty.")
    digest = hashlib.sha256(value.lower().encode("utf-8")).hexdigest()[:16]
    return f"usr_{digest}"


def render_replay_script(
    *,
    project_key: str,
    api_base_url: str,
    sdk_url: str = DEFAULT_SDK_URL,
    auto_start: bool = False,
) -> str:
    consent_line = "" if auto_start else "s.setAttribute('data-consent', 'false');\n"
    return (
        "<script>\n"
        "(function(w,d,k){\n"
        "w.replay = w.replay || function(){ (w.replay.q = w.replay.q || []).push(arguments) };\n"
        "var s = d.createElement('script');\n"
        "s.async = true;\n"
        f"s.src = '{_escape_js_single_quoted(sdk_url)}';\n"
        "s.setAttribute('data-project-key', k);\n"
        f"s.setAttribute('data-api-base-url', '{_escape_js_single_quoted(api_base_url)}');\n"
        f"{consent_line}"
        "d.head.appendChild(s);\n"
        f"}})(window, document, '{_escape_js_single_quoted(project_key)}');\n"
        "</script>"
    )
