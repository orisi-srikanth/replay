import { afterEach, describe, expect, it, vi } from "vitest";
import { startCursorTracking } from "./cursor-tracking";
import { startScrollTracking } from "./scroll-tracking";

afterEach(() => {
  vi.useRealTimers();
});

describe("cursor and scroll tracking", () => {
  it("throttles cursor movement events and removes the listener", () => {
    const emit = vi.fn();
    const stop = startCursorTracking(emit);
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 4, clientY: 9 }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 5, clientY: 10 }));

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      "cursor_move",
      { x: 4, y: 9 },
      expect.any(Number),
    );
    stop();
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 6, clientY: 11 }));
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("captures scroll position and calculated scroll depth", async () => {
    const emit = vi.fn();
    const stop = startScrollTracking(emit);
    window.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => window.setTimeout(resolve, 270));

    expect(emit).toHaveBeenCalledWith(
      "scroll",
      expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
        depth_percent: expect.any(Number),
        max_depth_percent: expect.any(Number),
      }),
    );
    stop();
  });
});
