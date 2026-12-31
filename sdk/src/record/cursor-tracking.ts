import { DEFAULT_BLOCKED_SELECTORS, isSensitiveElement } from "../masking/privacy";

export const MOUSE_MOVE_THROTTLE_MS = 50;

function resolveEventTimestamp(event: Event): number {
  if (event.timeStamp > 1e12) return event.timeStamp;
  if (event.timeStamp > 0) return performance.timeOrigin + event.timeStamp;
  return Date.now();
}

export function startCursorTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  blockedSelectors: string[] = [],
): () => void {
  const selectors =
    blockedSelectors.length > 0
      ? [...DEFAULT_BLOCKED_SELECTORS, ...blockedSelectors]
      : DEFAULT_BLOCKED_SELECTORS;
  let stopped = false;
  let lastCapturedAt = 0;
  let lastX: number | null = null;
  let lastY: number | null = null;

  const onMouseMove = (event: MouseEvent): void => {
    if (stopped) return;
    const target = event.target;
    if (target instanceof Element && isSensitiveElement(target, selectors)) {
      return;
    }
    const timestamp = resolveEventTimestamp(event);
    if (lastCapturedAt > 0 && timestamp - lastCapturedAt < MOUSE_MOVE_THROTTLE_MS) {
      return;
    }
    if (event.clientX === lastX && event.clientY === lastY) {
      return;
    }
    lastCapturedAt = timestamp;
    lastX = event.clientX;
    lastY = event.clientY;
    emit("cursor_move", { x: event.clientX, y: event.clientY }, timestamp);
  };

  document.addEventListener("mousemove", onMouseMove, { passive: true });
  return () => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener("mousemove", onMouseMove);
  };
}
