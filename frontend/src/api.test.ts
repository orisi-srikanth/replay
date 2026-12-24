import { describe, expect, it } from "vitest";

import {
  defaultApiBaseUrl,
  normalizeApiBaseUrl,
  normalizeReplayApiBaseUrl,
  resolveLocalDevApiBaseUrl,
} from "./api";

describe("default API base URL", () => {
  it.each([
    ["localhost", "http://localhost:8000/api/v1"],
    ["127.0.0.1", "http://127.0.0.1:8000/api/v1"],
    ["192.168.1.20", "http://127.0.0.1:8000/api/v1"],
  ])("uses a compatible API host for %s", (hostname, expected) => {
    expect(defaultApiBaseUrl(hostname)).toBe(expected);
  });

  it("uses same-origin /api/v1 over https for deployed domains", () => {
    expect(defaultApiBaseUrl("brightcone.ai", "https:")).toBe("/api/v1");
  });

  it("normalizes origin-only VITE_API_BASE_URL values to include /api/v1", () => {
    expect(normalizeApiBaseUrl("https://session-replay-54ob.onrender.com")).toBe(
      "https://session-replay-54ob.onrender.com/api/v1",
    );
    expect(normalizeApiBaseUrl("https://session-replay-54ob.onrender.com/")).toBe(
      "https://session-replay-54ob.onrender.com/api/v1",
    );
    expect(normalizeApiBaseUrl("https://session-replay-54ob.onrender.com/api/v1/")).toBe(
      "https://session-replay-54ob.onrender.com/api/v1",
    );
    expect(normalizeApiBaseUrl("/api/v1")).toBe("/api/v1");
  });

  it("normalizes VITE_REPLAY_API_BASE_URL without duplicating /ingest/events", () => {
    expect(
      normalizeReplayApiBaseUrl("https://session-replay-54ob.onrender.com/api/v1"),
    ).toBe("https://session-replay-54ob.onrender.com/api/v1");
    expect(
      normalizeReplayApiBaseUrl("https://session-replay-54ob.onrender.com"),
    ).toBe("https://session-replay-54ob.onrender.com/api/v1");
    expect(
      normalizeReplayApiBaseUrl(
        "https://session-replay-54ob.onrender.com/api/v1/ingest/events",
      ),
    ).toBe("https://session-replay-54ob.onrender.com/api/v1");
    expect(
      normalizeReplayApiBaseUrl("", "http://127.0.0.1:8000/api/v1"),
    ).toBe("http://127.0.0.1:8000/api/v1");
  });

  it("uses same-origin Vite proxy URL in dev when localhost UI calls 127.0.0.1 API", () => {
    expect(
      resolveLocalDevApiBaseUrl(
        "http://127.0.0.1:8000/api/v1",
        "http://localhost:5173",
        true,
      ),
    ).toBe("http://localhost:5173/api/v1");
    expect(
      resolveLocalDevApiBaseUrl(
        "http://127.0.0.1:8000/api/v1",
        "http://127.0.0.1:5173",
        true,
      ),
    ).toBe("http://127.0.0.1:8000/api/v1");
    expect(
      resolveLocalDevApiBaseUrl(
        "https://session-replay-54ob.onrender.com/api/v1",
        "http://localhost:5173",
        true,
      ),
    ).toBe("https://session-replay-54ob.onrender.com/api/v1");
    expect(
      resolveLocalDevApiBaseUrl(
        "http://127.0.0.1:8000/api/v1",
        "http://localhost:5173",
        false,
      ),
    ).toBe("http://127.0.0.1:8000/api/v1");
  });
});
