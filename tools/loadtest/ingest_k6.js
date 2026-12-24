// k6 load test targeting POST /api/v1/ingest/events.
import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  vus: 5,
  duration: "30s",
};

const API_BASE = __ENV.REPLAY_API_BASE_URL || "http://127.0.0.1:8000/api/v1";
const PROJECT_KEY = __ENV.REPLAY_PROJECT_KEY || "";
const ORIGIN = __ENV.REPLAY_ORIGIN || "http://localhost:5173";

function uuid4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export default function () {
  if (!PROJECT_KEY) {
    throw new Error("REPLAY_PROJECT_KEY environment variable is required.");
  }
  const now = new Date().toISOString();
  const payload = JSON.stringify({
    project_key: PROJECT_KEY,
    session_id: uuid4(),
    pseudonymous_user_id: `usr_loadtest_${__VU}`,
    events: [
      {
        event_id: uuid4(),
        timestamp: now,
        event_type: "page_view",
        data: { page_url: `${ORIGIN}/` },
      },
    ],
  });
  const res = http.post(`${API_BASE}/ingest/events`, payload, {
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
  });
  check(res, { "accepted 202": (r) => r.status === 202 });
  sleep(1);
}
