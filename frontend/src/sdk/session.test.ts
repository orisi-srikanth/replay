import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "./session";

describe("replay session identity", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("reuses an active tab session and creates a new one after idle expiry", () => {
    const first = createSession(1_000);
    const second = createSession(2_000);
    const expired = createSession(2_000 + 31 * 60 * 1000);

    expect(second.id).toBe(first.id);
    expect(expired.id).not.toBe(first.id);
  });

  it("persists session metadata and its one-time delivery state", () => {
    const metadata = {
      device_category: "Desktop" as const,
      browser_name: "Chrome",
      browser_version: "124",
      os_name: "Windows",
      os_version: "Unknown",
    };
    const first = createSession(1_000, metadata);
    first.markMetadataSent();

    const restored = createSession(2_000);

    expect(restored.id).toBe(first.id);
    expect(restored.metadata).toEqual(metadata);
    expect(restored.metadataSent).toBe(true);
  });
});
