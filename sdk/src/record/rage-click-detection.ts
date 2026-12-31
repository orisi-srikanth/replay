import { buildCssSelector, type ClickTracker } from "./click-tracking";
import type { ReplaySdkOptions } from "../types";

const EXCLUDED_RAPID_INPUT_TYPES = new Set([
  "number",
  "range",
  "checkbox",
  "radio",
]);
const EXCLUDED_RAPID_TAGS = new Set(["select", "video", "audio"]);

function isRapidInteractionExcluded(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (EXCLUDED_RAPID_TAGS.has(tag)) return true;
  if (tag === "input") {
    const type = element.getAttribute("type")?.trim().toLowerCase() ?? "text";
    return EXCLUDED_RAPID_INPUT_TYPES.has(type);
  }
  return false;
}

export function startRageClickDetection(
  clicks: ClickTracker,
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: Pick<ReplaySdkOptions, "rageClick"> = {},
): () => void {
  const threshold = options.rageClick?.threshold ?? 3;
  const intervalMs = options.rageClick?.intervalMs ?? 1_000;
  const radiusPx = options.rageClick?.radiusPx ?? 30;
  const maxRecent = Math.max(threshold * 4, 20);
  const recent: Array<{ element: Element; x: number; y: number; timestamp: number }> = [];

  const unsubscribe = clicks.subscribe((click) => {
    if (isRapidInteractionExcluded(click.element)) return;
    const current = {
      element: click.element,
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
    while (recent.length > maxRecent) {
      recent.shift();
    }
    const nearby = recent.filter(
      (item) =>
        item.element === current.element ||
        Math.hypot(item.x - current.x, item.y - current.y) <= radiusPx,
    );
    if (nearby.length === threshold) {
      emit(
        "rage_click",
        {
          x: current.x,
          y: current.y,
          count: nearby.length,
          click_count: nearby.length,
          window_ms: intervalMs,
          radius_px: radiusPx,
          target_tag: click.element.tagName.toLowerCase(),
          selector: buildCssSelector(click.element),
        },
        current.timestamp,
      );
    }
  });

  return () => {
    unsubscribe();
    recent.length = 0;
  };
}
