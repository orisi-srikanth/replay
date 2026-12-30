import { afterEach, describe, expect, it, vi } from "vitest";
import type { eventWithTime } from "rrweb";
import {
  createCursorSynchronizer,
  extractCursorTimeline,
  findCursorSampleIndex,
} from "./utils/replay-cursor";
import { mountReplayPlayer, stopReplayPlayer } from "./components/replay-player";
import { root } from "./utils/dom";
import type { SessionDetail } from "./types";

const mockPlayer = vi.hoisted(() => {
  document.body.innerHTML = '<div id="app"></div>';
  return {
  currentTime: 0,
  playing: false,
  speed: 1,
  handlers: new Map<string, Array<(payload?: unknown) => void>>(),
  pause: vi.fn(),
  play: vi.fn(),
  setConfig: vi.fn(),
  destroy: vi.fn(),
  mouseEl: null as HTMLDivElement | null,
  };
});

vi.mock("rrweb", () => ({
  Replayer: vi.fn(function (_events: unknown[], options?: { root?: HTMLElement }) {
    mockPlayer.currentTime = 0;
    mockPlayer.playing = false;
    mockPlayer.speed = 1;
    mockPlayer.handlers.clear();

    if (options?.root) {
      const wrapper = document.createElement("div");
      wrapper.className = "replayer-wrapper";
      const mouse = document.createElement("div");
      mouse.className = "replayer-mouse";
      const tail = document.createElement("canvas");
      tail.className = "replayer-mouse-tail";
      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-same-origin");
      iframe.setAttribute("width", "1280");
      iframe.setAttribute("height", "720");
      wrapper.append(mouse, tail, iframe);
      Object.defineProperties(options.root, {
        clientWidth: { configurable: true, get: () => 640 },
        clientHeight: { configurable: true, get: () => 360 },
      });
      options.root.appendChild(wrapper);
      mockPlayer.mouseEl = mouse;
    }

    mockPlayer.pause.mockReset().mockImplementation((offset?: number) => {
      if (typeof offset === "number") mockPlayer.currentTime = offset;
      mockPlayer.playing = false;
    });
    mockPlayer.play.mockReset().mockImplementation((offset?: number) => {
      if (typeof offset === "number") mockPlayer.currentTime = offset;
      mockPlayer.playing = true;
    });
    mockPlayer.setConfig.mockReset().mockImplementation((cfg: { speed?: number }) => {
      if (typeof cfg.speed === "number") mockPlayer.speed = cfg.speed;
    });
    mockPlayer.destroy.mockReset();

    return {
      getMetaData: () => ({ totalTime: 5000 }),
      getCurrentTime: () => mockPlayer.currentTime,
      isPlaying: () => mockPlayer.playing,
      pause: mockPlayer.pause,
      play: mockPlayer.play,
      setConfig: mockPlayer.setConfig,
      on: (event: string, cb: (payload?: unknown) => void) => {
        const list = mockPlayer.handlers.get(event) ?? [];
        list.push(cb);
        mockPlayer.handlers.set(event, list);
      },
      destroy: mockPlayer.destroy,
    };
  }),
}));

function buildSession(): SessionDetail {
  const base = 1_700_000_000_000;
  return {
    session_id: "sess-cursor-1",
    pseudonymous_user_id: "usr_1",
    started_at: new Date(base).toISOString(),
    duration_seconds: 5,
    page_url: "https://app.example.com/",
    click_count: 1,
    scroll_event_count: 0,
    scroll_depth_percent: 0,
    frustration_events: 0,
    frustration_score: 0,
    total_event_count: 6,
    recording_status: "Completed",
    device_category: "Desktop",
    browser_name: "Chrome",
    browser_version: "120",
    os_name: "Windows",
    os_version: "11",
    event_offset: 0,
    has_more_events: false,
    events: [
      {
        timestamp: new Date(base).toISOString(),
        event_type: "rrweb:4",
        data: { type: 4, timestamp: base, data: { href: "https://app.example.com/", width: 1280, height: 720 } },
      },
      {
        timestamp: new Date(base + 10).toISOString(),
        event_type: "rrweb:2",
        data: { type: 2, timestamp: base + 10, data: { node: { type: 0, id: 1, childNodes: [] } } },
      },
      {
        timestamp: new Date(base + 500).toISOString(),
        event_type: "rrweb:3",
        data: {
          type: 3,
          timestamp: base + 500,
          data: {
            source: 1,
            positions: [
              { x: 100, y: 120, id: 4, timeOffset: -100 },
              { x: 240, y: 260, id: 4, timeOffset: 0 },
            ],
          },
        },
      },
      {
        timestamp: new Date(base + 2000).toISOString(),
        event_type: "page_view",
        data: { page_url: "https://app.example.com/pricing" },
      },
      {
        timestamp: new Date(base + 2100).toISOString(),
        event_type: "rrweb:2",
        data: { type: 2, timestamp: base + 2100, data: { node: { type: 0, id: 10, childNodes: [] } } },
      },
      {
        timestamp: new Date(base + 2500).toISOString(),
        event_type: "rrweb:3",
        data: {
          type: 3,
          timestamp: base + 2500,
          data: {
            source: 1,
            positions: [{ x: 480, y: 360, id: 14, timeOffset: 0 }],
          },
        },
      },
    ],
  };
}

describe("replay cursor synchronization", () => {
  afterEach(() => {
    stopReplayPlayer();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("extracts and binary-searches recorded cursor samples chronologically", () => {
    const base = 1_700_000_000_000;
    const events: eventWithTime[] = [
      {
        type: 3,
        timestamp: base + 500,
        data: {
          source: 1,
          positions: [
            { x: 10, y: 20, id: 2, timeOffset: -100 },
            { x: 30, y: 40, id: 2, timeOffset: 0 },
          ],
        },
      } as unknown as eventWithTime,
      {
        type: 3,
        timestamp: base + 1200,
        data: { source: 6, positions: [{ x: 90, y: 110, id: 3, timeOffset: 0 }] },
      } as unknown as eventWithTime,
    ];
    const samples = extractCursorTimeline(events, base);
    expect(samples).toEqual([
      { offsetMs: 400, x: 10, y: 20 },
      { offsetMs: 500, x: 30, y: 40 },
      { offsetMs: 1200, x: 90, y: 110 },
    ]);
    expect(findCursorSampleIndex(samples, 100)).toBe(-1);
    expect(findCursorSampleIndex(samples, 450)).toBe(0);
    expect(findCursorSampleIndex(samples, 500)).toBe(1);
    expect(findCursorSampleIndex(samples, 2000)).toBe(2);
  });

  it("resets cursor before first movement and applies fallback coordinates when rrweb misses a node", () => {
    const container = document.createElement("div");
    const mouse = document.createElement("div");
    mouse.className = "replayer-mouse";
    container.appendChild(mouse);

    const sync = createCursorSynchronizer(container, [
      { offsetMs: 400, x: 120, y: 180 },
      { offsetMs: 900, x: 320, y: 410 },
    ]);

    sync(500, false);
    expect(mouse.style.left).toBe("120px");
    expect(mouse.style.top).toBe("180px");
    expect(mouse.getAttribute("data-cursor-active")).toBe("true");

    sync(950, false);
    expect(mouse.style.left).toBe("320px");
    expect(mouse.style.top).toBe("410px");

    sync(100, true);
    expect(mouse.style.left).toBe("");
    expect(mouse.style.top).toBe("");
    expect(mouse.hasAttribute("data-cursor-active")).toBe(false);
  });

  it("keeps playback loop alive across frames, supports pause/resume, seek, restart, 2x speed, and SPA navigation", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    root.innerHTML = `
      <div data-replay-root></div>
      <button data-replay-restart>Restart</button>
      <button data-replay-toggle>Play</button>
      <select data-replay-speed><option value="1">1x</option><option value="2">2x</option></select>
      <input data-replay-seek type="range" min="0" max="100" value="0" />
      <div data-replay-progress></div>
      <div data-timeline-markers></div>
      <span data-replay-time></span>
      <ol data-replay-activity-list></ol>
    `;
    mountReplayPlayer(buildSession());

    const toggle = root.querySelector<HTMLButtonElement>("[data-replay-toggle]")!;
    const restart = root.querySelector<HTMLButtonElement>("[data-replay-restart]")!;
    const seek = root.querySelector<HTMLInputElement>("[data-replay-seek]")!;
    const speed = root.querySelector<HTMLSelectElement>("[data-replay-speed]")!;
    const mouse = root.querySelector<HTMLElement>(".replayer-mouse")!;

    // Start playback and advance across multiple frames
    toggle.click();
    expect(mockPlayer.play).toHaveBeenCalledWith(0);
    expect(rafQueue.length).toBe(1);
    expect(root.querySelectorAll(".replayer-mouse")).toHaveLength(1);
    const wrapper = root.querySelector<HTMLElement>(".replayer-wrapper")!;
    expect(wrapper.style.getPropertyValue("--replay-stage-scale")).toBe("0.5");

    mockPlayer.currentTime = 500;
    rafQueue.shift()!(16);
    expect(mouse.style.left).toBe("240px");
    expect(mouse.style.top).toBe("260px");
    expect(seek.value).toBe("500");
    // Must continue scheduling rAF on subsequent frames
    expect(rafQueue.length).toBe(1);

    // Click interaction spawns click pulse at current cursor coordinates
    (mockPlayer.handlers.get("mouse-interaction") ?? []).forEach((cb) => cb({ type: 2 }));
    await Promise.resolve();
    const wave = root.querySelector<HTMLElement>(".replay-click-wave");
    expect(wave).not.toBeNull();
    expect(wave?.style.left).toBe("240px");
    expect(wave?.style.top).toBe("260px");
    expect(root.querySelectorAll(".replayer-mouse")).toHaveLength(1);

    // Pause and resume must continue from currentTime (not reset to 0)
    toggle.click();
    expect(mockPlayer.pause).toHaveBeenCalled();
    toggle.click();
    expect(mockPlayer.play).toHaveBeenLastCalledWith(500);

    // 2x speed change
    speed.value = "2";
    speed.dispatchEvent(new Event("change"));
    expect(mockPlayer.setConfig).toHaveBeenCalledWith({ speed: 2 });

    // Seek forward across SPA navigation snapshot
    seek.value = "2500";
    seek.dispatchEvent(new Event("input"));
    expect(mouse.style.left).toBe("480px");
    expect(mouse.style.top).toBe("360px");

    // Seek backward
    seek.value = "400";
    seek.dispatchEvent(new Event("input"));
    expect(mouse.style.left).toBe("100px");
    expect(mouse.style.top).toBe("120px");

    // Restart resets cursor
    restart.click();
    expect(mouse.style.left).toBe("");
    expect(mouse.style.top).toBe("");
  });
});
