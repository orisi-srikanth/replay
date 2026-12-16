import { afterEach, describe, expect, it, vi } from "vitest";
import { startClickTracking } from "./click-tracking";
import { startDeadClickDetection } from "./dead-click-detection";
import { startRageClickDetection } from "./rage-click-detection";

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

function click(element: Element, x = 20, y = 30): void {
  element.dispatchEvent(
    new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }),
  );
}

describe("click behaviour heuristics", () => {
  it("marks only cursor-pointer custom elements with no observed response as dead clicks", async () => {
    const target = document.createElement("div");
    target.style.cursor = "pointer";
    document.body.appendChild(target);
    const emit = vi.fn();
    const clicks = startClickTracking(emit);
    const stopDeadClicks = startDeadClickDetection(
      clicks,
      emit,
      { deadClick: { responseWindowMs: 1 } },
    );

    click(target);
    await new Promise((resolve) => window.setTimeout(resolve, 10));

    expect(emit).toHaveBeenCalledWith(
      "dead_click",
      expect.objectContaining({
        heuristic: "pointer-cursor-without-navigation-or-dom-mutation",
      }),
      expect.any(Number),
    );
    stopDeadClicks();
    clicks.stop();
  });

  it("detects repeated nearby clicks inside the configured interval", () => {
    const target = document.createElement("button");
    document.body.appendChild(target);
    const emit = vi.fn();
    const clicks = startClickTracking(emit);
    const stopRageClicks = startRageClickDetection(clicks, emit, {
      rageClick: { threshold: 3, intervalMs: 1_000, radiusPx: 20 },
    });

    click(target, 10, 10);
    click(target, 12, 12);
    click(target, 14, 14);

    expect(emit).toHaveBeenCalledWith(
      "rage_click",
      expect.objectContaining({ click_count: 3, radius_px: 20 }),
      expect.any(Number),
    );
    stopRageClicks();
    clicks.stop();
  });

  it("does not classify a generic non-interactive click as a dead click", async () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const emit = vi.fn();
    const clicks = startClickTracking(emit);
    const stopDeadClicks = startDeadClickDetection(
      clicks,
      emit,
      { deadClick: { responseWindowMs: 1 } },
    );

    click(target);
    await new Promise((resolve) => window.setTimeout(resolve, 10));

    expect(emit).not.toHaveBeenCalledWith(
      "dead_click",
      expect.anything(),
      expect.anything(),
    );
    stopDeadClicks();
    clicks.stop();
  });
});
