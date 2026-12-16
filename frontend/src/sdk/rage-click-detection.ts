import type { ClickTracker } from "./click-tracking";
import type { ReplaySdkOptions } from "./types";

export function startRageClickDetection(
  clicks: ClickTracker,
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: Pick<ReplaySdkOptions, "rageClick"> = {},
): () => void {
  const threshold = options.rageClick?.threshold ?? 3;
  const intervalMs = options.rageClick?.intervalMs ?? 1_000;
  const radiusPx = options.rageClick?.radiusPx ?? 30;
  const recent: Array<{ x: number; y: number; timestamp: number }> = [];
  const unsubscribe = clicks.subscribe((click) => {
    const current = {
      x: click.x,
      y: click.y,
      timestamp: click.timestamp,
    };
    recent.push(current);
    while (
      recent.length > 0 &&
      current.timestamp - recent[0].timestamp > intervalMs
    ) {
      recent.shift();
    }
    const nearby = recent.filter(
      (item) => Math.hypot(item.x - current.x, item.y - current.y) <= radiusPx,
    );
    if (nearby.length === threshold) {
      emit("rage_click", {
        x: current.x,
        y: current.y,
        click_count: nearby.length,
        window_ms: intervalMs,
        radius_px: radiusPx,
        target_tag: click.element.tagName.toLowerCase(),
      }, current.timestamp);
    }
  });

  return () => {
    unsubscribe();
    recent.length = 0;
  };
}
