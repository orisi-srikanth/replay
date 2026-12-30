import { afterAll, describe, expect, it, vi } from "vitest";

const replayMock = vi.hoisted(() => ({
  events: [] as Array<{ type?: number }>,
  currentTime: 0,
  playing: false,
  stageWidth: 1000,
  stageHeight: 600,
  recordedWidth: 500,
  recordedHeight: 300,
  pause: vi.fn(),
  play: vi.fn(),
  setConfig: vi.fn(),
  on: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock("rrweb", () => ({
  Replayer: vi.fn(function (events: Array<{ type?: number }>, options?: { root?: HTMLElement }) {
    replayMock.events = events;
    if (options?.root) {
      const wrapper = document.createElement("div");
      wrapper.className = "replayer-wrapper";
      const mouse = document.createElement("div");
      mouse.className = "replayer-mouse";
      mouse.style.left = "42px";
      mouse.style.top = "64px";
      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-same-origin");
      iframe.setAttribute("width", String(replayMock.recordedWidth));
      iframe.setAttribute("height", String(replayMock.recordedHeight));
      wrapper.appendChild(mouse);
      wrapper.appendChild(iframe);
      Object.defineProperties(options.root, {
        clientWidth: { configurable: true, get: () => replayMock.stageWidth },
        clientHeight: { configurable: true, get: () => replayMock.stageHeight },
      });
      options.root.appendChild(wrapper);
    }
    replayMock.currentTime = 0;
    replayMock.playing = false;
    replayMock.pause.mockReset().mockImplementation((time?: number) => {
      if (typeof time === "number") replayMock.currentTime = time;
      replayMock.playing = false;
    });
    replayMock.play.mockReset().mockImplementation((time?: number) => {
      if (typeof time === "number") replayMock.currentTime = time;
      replayMock.playing = true;
    });
    replayMock.setConfig.mockReset();
    const handlers = new Map<string, Array<(payload?: unknown) => void>>();
    replayMock.on.mockReset().mockImplementation((event: string, cb: (payload?: unknown) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(cb);
      handlers.set(event, list);
    });
    (replayMock as { emit?: (event: string, payload?: unknown) => void }).emit = (
      event: string,
      payload?: unknown,
    ) => {
      (handlers.get(event) ?? []).forEach((cb) => cb(payload));
    };
    replayMock.destroy.mockReset();
    return {
      getMetaData: () => ({ totalTime: 60_000 }),
      getCurrentTime: () => replayMock.currentTime,
      isPlaying: () => replayMock.playing,
      pause: replayMock.pause,
      play: replayMock.play,
      setConfig: replayMock.setConfig,
      on: replayMock.on,
      destroy: replayMock.destroy,
    };
  }),
}));

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  } as Response;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for project navigation.");
}

describe("project dashboard routes", () => {
  it("loads scoped analytics, recordings, replay details, and persistent SDK settings", async () => {
    replayMock.stageWidth = 1000;
    replayMock.stageHeight = 600;
    replayMock.recordedWidth = 500;
    replayMock.recordedHeight = 300;
    vi.stubEnv("VITE_API_MODE", "api");
    vi.stubEnv("VITE_REPLAY_API_BASE_URL", "https://session-replay-54ob.onrender.com/api/v1");
    vi.stubEnv("VITE_SDK_BUNDLE_URL", "https://cdn.example.test/replay.js");
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = "#/projects";
    const firstProject = {
      id: "project-one",
      website_name: "First site",
      website_url: "https://first.example",
      industry: "Technology",
      created_at: "2026-12-15T00:00:00Z",
      is_active: true,
      project_key_prefix: "bc_live_A",
      key_rotated_at: null,
    };
    const secondProject = {
      ...firstProject,
      id: "project-two",
      website_name: "Second site",
      website_url: "https://second.example",
      project_key_prefix: "bc_live_B",
      enabled: true,
      sample_rate: 100,
      require_consent: false,
      masking_mode: "strict" as const,
      mask_selectors: [] as string[],
      block_selectors: [] as string[],
      phi: true,
      retention_days: 30,
    };
    const sessionId = "session-two";
    const requests: string[] = [];
    let updatedRulesPayload: Record<string, unknown> | null = null;
    let deletedSession = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = new URL(String(input));
      requests.push(requestUrl.pathname);
      if (requestUrl.pathname.endsWith("/auth/refresh")) {
        return response({
          access_token: "access-token",
          expires_in: 900,
          user: {
            id: "user-1",
            full_name: "Project Owner",
            email: "owner@example.com",
          },
        });
      }
      if (requestUrl.pathname.endsWith("/auth/me")) {
        return response({
          id: "user-1",
          full_name: "Project Owner",
          email: "owner@example.com",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects") {
        return response([firstProject, secondProject]);
      }
      if (requestUrl.pathname === "/api/v1/projects/project-two" && init?.method === "PATCH") {
        updatedRulesPayload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        Object.assign(secondProject, updatedRulesPayload);
        return response(secondProject);
      }
      if (requestUrl.pathname === "/api/v1/projects/project-two") {
        return response(secondProject);
      }
      if (requestUrl.pathname === "/api/v1/projects/project-two/key") {
        return response({
          project_id: "project-two",
          key_prefix: "bc_live_B",
          is_active: true,
          key_rotated_at: null,
          key_available: true,
          project_key: "bc_live_B12345678901234567890123",
          message: "Owner key",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects/project-two/analytics") {
        return response({
          total_sessions: 7,
          total_page_views: 19,
          average_session_duration_seconds: 45,
          total_clicks: 23,
          scroll_depth_percent: 67,
          recent_sessions: [{
            session_id: sessionId,
            pseudonymous_user_id: "usr_owner42",
            started_at: "2026-12-15T10:00:00Z",
            duration_seconds: 45,
            recording_status: "Interrupted",
            page_url: "https://second.example/pricing",
            click_count: 2,
            scroll_event_count: 1,
            scroll_depth_percent: 67,
            frustration_events: 0,
            total_event_count: 9,
            device_category: "Mobile",
            browser_name: "Safari",
            browser_version: "17",
            os_name: "iOS",
            os_version: "17.4",
          }],
          session_trends: [{ date: "2026-12-15", sessions: 7 }],
          most_visited_pages: [],
          device_breakdown: [{ name: "Mobile", version: null, sessions: 7 }],
          browser_breakdown: [{ name: "Safari", version: "17", sessions: 7 }],
          operating_system_breakdown: [{ name: "iOS", version: "17.4", sessions: 7 }],
        });
      }
      if (requestUrl.pathname === "/api/v1/projects/project-two/sessions") {
        return response(deletedSession ? [] : [{
          session_id: sessionId,
          pseudonymous_user_id: "usr_owner42",
          started_at: "2026-12-15T10:00:00Z",
          duration_seconds: 45,
          recording_status: "Interrupted",
          page_url: "https://second.example/pricing",
          click_count: 2,
          scroll_event_count: 1,
          scroll_depth_percent: 67,
          frustration_events: 0,
          total_event_count: 9,
          device_category: "Mobile",
          browser_name: "Safari",
          browser_version: "17",
          os_name: "iOS",
          os_version: "17.4",
        }]);
      }
      if (
        requestUrl.pathname === `/api/v1/projects/project-two/sessions/${sessionId}` &&
        init?.method === "DELETE"
      ) {
        deletedSession = true;
        return response(undefined, 204);
      }
      if (requestUrl.pathname === `/api/v1/projects/project-two/sessions/${sessionId}`) {
        return response({
          session_id: sessionId,
          pseudonymous_user_id: "usr_owner42",
          started_at: "2026-12-15T10:00:00Z",
          duration_seconds: 45,
          recording_status: "Interrupted",
          page_url: "https://second.example/pricing",
          click_count: 2,
          scroll_event_count: 1,
          scroll_depth_percent: 67,
          frustration_events: 0,
          total_event_count: 9,
          device_category: "Mobile",
          browser_name: "Safari",
          browser_version: "17",
          os_name: "iOS",
          os_version: "17.4",
          events: [
            {
              timestamp: "2026-12-15T10:00:00Z",
              event_type: "rrweb:incremental",
              data: {
                type: 3,
                timestamp: Date.parse("2026-12-15T10:00:00Z"),
                data: { source: 2 },
              },
            },
            {
              timestamp: "2026-12-15T10:00:00Z",
              event_type: "rrweb:full-snapshot",
              data: {
                type: 2,
                timestamp: Date.parse("2026-12-15T10:00:00Z"),
                data: { node: { type: 0, childNodes: [] } },
              },
            },
            {
              timestamp: "2026-12-15T10:00:00Z",
              event_type: "rrweb:4",
              data: {
                type: 4,
                timestamp: Date.parse("2026-12-15T10:00:00Z"),
                data: { href: "https://second.example/", width: 1280, height: 720 },
              },
            },
            {
              timestamp: "2026-12-15T10:00:00Z",
              event_type: "page_view",
              data: { page_url: "https://second.example/" },
            },
            {
              timestamp: "2026-12-15T10:00:10Z",
              event_type: "click",
              data: { x: 10, y: 20, target_tag: "button" },
            },
            {
              timestamp: "2026-12-15T10:00:20Z",
              event_type: "scroll",
              data: {
                y: 300,
                depth_percent: 67,
                document_height: 900,
                viewport_height: 300,
              },
            },
            {
              timestamp: "2026-12-15T10:00:30Z",
              event_type: "page_view",
              data: { page_url: "https://second.example/pricing?private=value" },
            },
            {
              timestamp: "2026-12-15T10:00:35Z",
              event_type: "javascript_error",
              data: { name: "Error", message: "private details" },
            },
            {
              timestamp: "2026-12-15T10:00:36Z",
              event_type: "dead_click",
              data: { x: 30, y: 40 },
            },
            {
              timestamp: "2026-12-15T10:00:37Z",
              event_type: "rage_click",
              data: { x: 30, y: 40, count: 4 },
            },
            {
              timestamp: "2026-12-15T10:00:40Z",
              event_type: "custom_event",
              data: { secret: "not rendered" },
            },
          ],
          event_offset: 0,
          has_more_events: false,
        });
      }
      throw new Error(`Unexpected API request: ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");
    await waitFor(() => Boolean(document.querySelector(".project-dashboard-link")));

    const dashboardLinks = [...document.querySelectorAll<HTMLAnchorElement>(".project-dashboard-link")];
    expect(dashboardLinks).toHaveLength(2);
    expect(dashboardLinks[1].getAttribute("href")).toBe("#/projects/project-two/dashboard");
    dashboardLinks[1].click();
    await waitFor(() => Boolean(document.querySelector(".project-metric-grid")));
    expect(document.querySelector(".project-sidebar-name")?.textContent).toContain("Second site");
    expect(document.querySelector(".project-metric-grid .metric-card strong")?.textContent).toBe("7");
    expect(document.querySelector(".project-dashboard-page")?.textContent).toContain("Safari");
    expect(document.querySelector(".project-dashboard-page")?.textContent).toContain("17.4");
    expect(document.querySelector(".app-shell")?.textContent).not.toContain("120");
    expect(requests).toContain("/api/v1/projects/project-two/analytics");
    expect(requests).not.toContain("/api/v1/projects/project-one/analytics");

    window.location.hash = "#/projects/project-two/recordings";
    await waitFor(() => Boolean(document.querySelector(".recording-row[href]")));
    expect(document.querySelector(".recording-row")?.textContent).toContain("session-two");
    document.querySelector<HTMLAnchorElement>(".recording-row[href]")?.click();
    await waitFor(() => Boolean(document.querySelector(".replay-layout")));
    expect(document.querySelector(".project-side-nav .active")?.textContent).toContain("Recordings");
    expect(document.querySelector(".replay-session-summary")?.textContent).toContain("usr_owner42");
    expect(document.querySelector(".replay-message")?.textContent).toBe("");
    const frustrationFilter = document.querySelector<HTMLSelectElement>("[data-frustration-filter]")!;
    const visibleFrustrationTypes = (): string[] =>
      [...document.querySelectorAll<HTMLLIElement>("[data-frustration-event]")]
        .filter((row) => !row.hidden)
        .map((row) => row.dataset.eventType ?? "")
        .sort();
    expect(frustrationFilter.value).toBe("all");
    expect(visibleFrustrationTypes()).toEqual([
      "dead_click",
      "javascript_error",
      "rage_click",
    ]);
    const deadClickTimestamp = document.querySelector<HTMLLIElement>('[data-event-type="dead_click"] span')?.textContent;
    frustrationFilter.value = "dead_click";
    frustrationFilter.dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibleFrustrationTypes()).toEqual(["dead_click"]);
    expect(document.querySelector<HTMLLIElement>('[data-event-type="dead_click"] span')?.textContent)
      .toBe(deadClickTimestamp);
    frustrationFilter.value = "rage_click";
    frustrationFilter.dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibleFrustrationTypes()).toEqual(["rage_click"]);
    frustrationFilter.value = "all";
    frustrationFilter.dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibleFrustrationTypes()).toEqual([
      "dead_click",
      "javascript_error",
      "rage_click",
    ]);
    expect(replayMock.events.map((event) => event.type)).toEqual([4, 2, 3]);
    const replayWrapper = document.querySelector<HTMLElement>(".replayer-wrapper");
    expect(replayWrapper?.style.transform).toBe("translate(-50%, -50%) scale(2)");
    replayMock.stageHeight = 150;
    window.dispatchEvent(new Event("resize"));
    expect(replayWrapper?.style.transform).toBe("translate(-50%, -50%) scale(0.5)");
    expect(document.querySelectorAll(".replay-activity-item")).toHaveLength(6);
    expect(document.querySelectorAll(".timeline-marker")).toHaveLength(2);
    expect(document.querySelector(".replay-activity-timeline")?.textContent)
      .not.toContain("private details");
    expect(document.querySelector(".replay-activity-timeline")?.textContent)
      .not.toContain("private=value");
    document.querySelector<HTMLButtonElement>('[data-activity-index="1"]')?.click();
    expect(document.querySelectorAll(".replay-click-wave")).toHaveLength(1);
    (replayMock as { emit?: (event: string, payload?: unknown) => void }).emit?.(
      "mouse-interaction",
      { type: 2 },
    );
    await new Promise((resolve) => queueMicrotask(resolve));
    expect(document.querySelectorAll(".replay-click-wave")).toHaveLength(2);
    document.querySelector<HTMLButtonElement>('[data-activity-index="2"]')?.click();
    expect(replayMock.pause).toHaveBeenCalledWith(20_000);
    document.querySelector<HTMLButtonElement>("[data-replay-restart]")?.click();
    expect(replayMock.pause).toHaveBeenCalledWith(0);
    expect(replayMock.play).toHaveBeenCalledWith(0);
    expect(document.querySelector(".replay-activity-timeline")?.textContent)
      .toContain("Custom event");

    vi.spyOn(window, "confirm").mockReturnValue(true);
    window.location.hash = "#/projects/project-two/recordings";
    await waitFor(() => Boolean(document.querySelector("[data-delete-session]")));
    document.querySelector<HTMLButtonElement>("[data-delete-session]")?.click();
    await waitFor(() => Boolean(document.querySelector(".recordings-empty")));
    expect(deletedSession).toBe(true);

    window.location.hash = "#/projects/project-two/settings";
    await waitFor(() => Boolean(document.querySelector("[data-project-settings-form]")));
    expect(document.querySelector(".project-key-control code")?.textContent)
      .toBe("bc_live_B12345678901234567890123");
    expect(document.querySelector("[data-install-snippet]")?.textContent)
      .toContain("https://cdn.example.test/replay.js");
    expect(document.querySelector("[data-install-snippet]")?.textContent)
      .toContain("bc_live_B12345678901234567890123");
    expect(document.querySelector("[data-install-snippet]")?.textContent)
      .toContain("s.setAttribute('data-api-base-url', 'https://session-replay-54ob.onrender.com/api/v1');");
    expect(localStorage.getItem("brightcone.project.key")).toBeNull();
    expect(sessionStorage.getItem("brightcone.project.key")).toBeNull();

    const rulesForm = document.querySelector<HTMLFormElement>("[data-project-rules-form]");
    expect(rulesForm).not.toBeNull();
    (rulesForm!.elements.namedItem("requireConsent") as HTMLInputElement).checked = true;
    (rulesForm!.elements.namedItem("enabled") as HTMLInputElement).checked = false;
    (rulesForm!.elements.namedItem("phi") as HTMLInputElement).checked = false;
    (rulesForm!.elements.namedItem("sampleRate") as HTMLInputElement).value = "25";
    (rulesForm!.elements.namedItem("retentionDays") as HTMLInputElement).value = "60";
    (rulesForm!.elements.namedItem("maskingMode") as HTMLSelectElement).value = "inputs";
    (rulesForm!.elements.namedItem("maskSelectors") as HTMLTextAreaElement).value = ".ssn\n[data-private]";
    (rulesForm!.elements.namedItem("blockSelectors") as HTMLTextAreaElement).value = ".payment-form";
    rulesForm!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => updatedRulesPayload !== null);
    expect(updatedRulesPayload).toEqual({
      enabled: false,
      require_consent: true,
      phi: false,
      sample_rate: 25,
      retention_days: 60,
      masking_mode: "inputs",
      mask_selectors: [".ssn", "[data-private]"],
      block_selectors: [".payment-form"],
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.innerHTML = "";
    window.location.hash = "";
  });
});
