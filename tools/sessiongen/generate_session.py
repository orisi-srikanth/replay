# Synthetic session traffic generator for Brightcone Replay ingestion testing.

import argparse
from datetime import UTC, datetime, timedelta
import json
from urllib import request
from uuid import uuid4


def build_batch(project_key: str, session_id: str, user_id: str) -> dict:
    now = datetime.now(UTC)
    snapshot = {
        "type": 2,
        "timestamp": int(now.timestamp() * 1000),
        "data": {
            "node": {
                "type": 0,
                "childNodes": [
                    {
                        "type": 2,
                        "tagName": "body",
                        "attributes": {},
                        "childNodes": [
                            {
                                "type": 2,
                                "tagName": "h1",
                                "attributes": {},
                                "childNodes": [{"type": 3, "textContent": "Synthetic Session"}],
                            }
                        ],
                    }
                ],
            }
        },
    }
    return {
        "project_key": project_key,
        "session_id": session_id,
        "pseudonymous_user_id": user_id,
        "session_metadata": {
            "device_category": "Desktop",
            "browser_name": "Chrome",
            "browser_version": "124",
            "os_name": "Windows",
            "os_version": "11",
        },
        "events": [
            {
                "event_id": str(uuid4()),
                "timestamp": now.isoformat(),
                "event_type": "recording_started",
                "data": {},
            },
            {
                "event_id": str(uuid4()),
                "timestamp": (now + timedelta(seconds=1)).isoformat(),
                "event_type": "rrweb:2",
                "data": {"event": snapshot, "page_url": "http://localhost:5173/"},
            },
            {
                "event_id": str(uuid4()),
                "timestamp": (now + timedelta(seconds=2)).isoformat(),
                "event_type": "page_view",
                "data": {"page_url": "http://localhost:5173/"},
            },
            {
                "event_id": str(uuid4()),
                "timestamp": (now + timedelta(seconds=3)).isoformat(),
                "event_type": "recording_ended",
                "data": {"reason": "logout"},
            },
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Send a synthetic session batch.")
    parser.add_argument("--project-key", required=True)
    parser.add_argument("--api-base-url", default="http://127.0.0.1:8000/api/v1")
    parser.add_argument("--origin", default="http://localhost:5173")
    parser.add_argument("--user-id", default="usr_synthetic01")
    args = parser.parse_args()

    session_id = str(uuid4())
    payload = json.dumps(build_batch(args.project_key, session_id, args.user_id)).encode("utf-8")
    req = request.Request(
        f"{args.api_base_url.rstrip('/')}/ingest/events",
        data=payload,
        method="POST",
        headers={"Content-Type": "application/json", "Origin": args.origin},
    )
    with request.urlopen(req, timeout=10) as resp:
        print(f"Status: {resp.status}, Session: {session_id}, Body: {resp.read().decode('utf-8')}")


if __name__ == "__main__":
    main()
