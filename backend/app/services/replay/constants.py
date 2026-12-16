from datetime import UTC, datetime, timedelta
from typing import Any

FRUSTRATION_EVENT_TYPES = {
    "rage_click",
    "dead_click",
    "javascript_error",
    "unhandled_rejection",
}
LIFECYCLE_EVENT_TYPES = {
    "recording_started",
    "recording_heartbeat",
    "recording_ended",
    "recording_failed",
}
RECORDING_FRESHNESS_WINDOW = timedelta(seconds=90)


def as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def mask_rrweb_input_values(value: Any) -> Any:
    if isinstance(value, list):
        return [mask_rrweb_input_values(item) for item in value]
    if not isinstance(value, dict):
        return value
    result: dict[str, Any] = {}
    for key, child in value.items():
        if key.lower() == "value":
            result[key] = ""
        else:
            result[key] = mask_rrweb_input_values(child)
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
