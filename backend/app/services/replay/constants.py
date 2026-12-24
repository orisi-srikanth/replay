import re
from datetime import UTC, datetime, timedelta
from typing import Any

EMAIL_PATTERN = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.IGNORECASE)
FRUSTRATION_EVENT_TYPES = {
    "rage_click",
    "dead_click",
    "error_click",
    "quick_back",
    "excessive_scroll",
    "javascript_error",
    "unhandled_rejection",
}
FRUSTRATION_WEIGHTS: dict[str, float] = {
    "rage_click": 3.0,
    "dead_click": 1.0,
    "error_click": 2.0,
    "quick_back": 1.5,
    "excessive_scroll": 1.0,
}
LIFECYCLE_EVENT_TYPES = {
    "recording_started",
    "recording_heartbeat",
    "recording_paused",
    "recording_ended",
    "recording_failed",
}
RECORDING_FRESHNESS_WINDOW = timedelta(seconds=90)


def as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _redact_text(text: str) -> str:
    return EMAIL_PATTERN.sub("[redacted-email]", text)


def mask_rrweb_input_values(
    value: Any,
    *,
    inside_style: bool = False,
    inside_attributes: bool = False,
) -> Any:
    if isinstance(value, list):
        return [
            mask_rrweb_input_values(
                item,
                inside_style=inside_style,
                inside_attributes=inside_attributes,
            )
            for item in value
        ]
    if isinstance(value, str):
        return value if inside_style else _redact_text(value)
    if not isinstance(value, dict):
        return value
    tag_name = str(value.get("tagName", "")).lower()
    style_context = inside_style or tag_name == "style" or value.get("isStyle") is True
    result: dict[str, Any] = {}
    for key, child in value.items():
        lower_key = key.lower()
        if lower_key == "value" and inside_attributes:
            result[key] = ""
        elif lower_key in ("_csstext", "style"):
            result[key] = child
        else:
            result[key] = mask_rrweb_input_values(
                child,
                inside_style=style_context,
                inside_attributes=lower_key == "attributes",
            )
    if (
        result.get("type") == 3
        and isinstance(result.get("data"), dict)
        and isinstance(result["data"].get("source"), int)
        and result["data"]["source"] == 5
    ):
        payload = result["data"].get("payload")
        if isinstance(payload, dict) and "text" in payload:
            payload["text"] = ""
    return result
