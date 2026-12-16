import { describe, expect, it } from "vitest";
import { detectSessionMetadata } from "./metadata";

describe("session environment metadata", () => {
  it("detects desktop Chrome and its major version", () => {
    const metadata = detectSessionMetadata(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    );

    expect(metadata).toEqual({
      device_category: "Desktop",
      browser_name: "Chrome",
      browser_version: "124",
      os_name: "Windows",
      os_version: "Unknown",
    });
  });

  it("detects mobile Chrome on Android", () => {
    const metadata = detectSessionMetadata(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
    );

    expect(metadata.device_category).toBe("Mobile");
    expect(metadata.browser_name).toBe("Chrome");
    expect(metadata.browser_version).toBe("125");
    expect(metadata.os_name).toBe("Android");
    expect(metadata.os_version).toBe("14");
  });

  it("detects tablet Safari on iPad", () => {
    const metadata = detectSessionMetadata(
      "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    );

    expect(metadata.device_category).toBe("Tablet");
    expect(metadata.browser_name).toBe("Safari");
    expect(metadata.browser_version).toBe("17");
    expect(metadata.os_name).toBe("iOS");
    expect(metadata.os_version).toBe("17.4");
  });

  it("uses Unknown when user-agent data is missing or unsupported", () => {
    expect(detectSessionMetadata("")).toEqual({
      device_category: "Unknown",
      browser_name: "Unknown",
      browser_version: "Unknown",
      os_name: "Unknown",
      os_version: "Unknown",
    });
    expect(detectSessionMetadata("CustomPrivateAgent/1.0").device_category).toBe("Unknown");
  });
});
