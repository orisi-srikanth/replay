import { afterEach, describe, expect, it, vi } from "vitest";
import { EventTransport } from "./transport";

function createTransport(
  onError: (error: Error) => void = vi.fn(),
  maxRetries = 0,
): EventTransport {
  return new EventTransport({
    projectKey: "bc_live_A12345678901234567890123",
    sessionId: "2f6cc50a-1648-46ae-b736-51de72c8df42",
    apiBaseUrl: "https://api.example.test/api/v1",
    batchSize: 10,
    flushIntervalMs: 60_000,
    maxRetries,
    maxPayloadBytes: 48_000,
    onError,
  });
}

describe("replay event transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("associates ordered event batches with the project and session", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const transport = createTransport();
    transport.enqueue("click", { x: 10, y: 20 }, 1_000);
    transport.enqueue("scroll", { depth_percent: 50 }, 2_000);

    await transport.flush();
    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(request.body)) as {
      project_key: string;
      session_id: string;
      events: Array<{ event_type: string; timestamp: string }>;
    };

    expect(url).toBe("https://api.example.test/api/v1/ingest/events");
    expect(body.project_key).toBe("bc_live_A12345678901234567890123");
    expect(body.session_id).toBe("2f6cc50a-1648-46ae-b736-51de72c8df42");
    expect(body.events.map((event) => event.event_type)).toEqual(["click", "scroll"]);
    expect(body.events.map((event) => event.timestamp)).toEqual([
      "1970-01-01T00:00:01.000Z",
      "1970-01-01T00:00:02.000Z",
    ]);
    await transport.dispose();
  });

  it("sends normalized session metadata once at the batch level", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    const onSessionMetadataSent = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const transport = new EventTransport({
      projectKey: "bc_live_A12345678901234567890123",
      sessionId: "2f6cc50a-1648-46ae-b736-51de72c8df42",
      apiBaseUrl: "https://api.example.test/api/v1",
      batchSize: 1,
      flushIntervalMs: 60_000,
      maxRetries: 0,
      maxPayloadBytes: 48_000,
      sessionMetadata: {
        device_category: "Desktop",
        browser_name: "Chrome",
        browser_version: "124",
        os_name: "Windows",
        os_version: "Unknown",
      },
      onSessionMetadataSent,
      onError: vi.fn(),
    });
    transport.enqueue("click", { x: 1, y: 1 });
    transport.enqueue("scroll", { depth_percent: 5 });

    await transport.flush();

    const requestBodies = fetchMock.mock.calls.map(([, request]) =>
      JSON.parse(String((request as RequestInit).body)) as Record<string, unknown>,
    );
    expect(requestBodies[0].session_metadata).toEqual({
      device_category: "Desktop",
      browser_name: "Chrome",
      browser_version: "124",
      os_name: "Windows",
      os_version: "Unknown",
    });
    expect(requestBodies[1]).not.toHaveProperty("session_metadata");
    expect(JSON.stringify(requestBodies)).not.toContain("Mozilla");
    expect(onSessionMetadataSent).toHaveBeenCalledTimes(1);
    await transport.dispose();
  });

  it("stops after the configured bounded retry count", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network unavailable"));
    const onError = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const transport = createTransport(onError, 0);
    transport.enqueue("page_view", { page_url: "https://example.test/" });

    await transport.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Replay ingestion could not reach the API." }),
    );
    await transport.dispose();
  });
});
