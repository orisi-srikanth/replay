import { describe, expect, it } from "vitest";

import { defaultApiBaseUrl } from "./api";

describe("default API base URL", () => {
  it.each([
    ["localhost", "http://localhost:8000/api/v1"],
    ["127.0.0.1", "http://127.0.0.1:8000/api/v1"],
    ["192.168.1.20", "http://127.0.0.1:8000/api/v1"],
  ])("uses a compatible API host for %s", (hostname, expected) => {
    expect(defaultApiBaseUrl(hostname)).toBe(expected);
  });
});
