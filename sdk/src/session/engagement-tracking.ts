export type EngagementTrigger =
  | "visibility_hidden"
  | "visibility_visible"
  | "window_blur"
  | "window_focus"
  | "pagehide"
  | "pageshow"
  | "navigation";

export interface EngagementTracker {
  onNavigate(nextPageSeq: number): void;
  getTotals(): {
    pageActiveMs: number;
    pageInactiveMs: number;
    sessionActiveMs: number;
    sessionInactiveMs: number;
    isActive: boolean;
  };
  stop(): void;
}

function nowMonotonic(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function readVisible(): boolean {
  return typeof document === "undefined" ? true : document.visibilityState !== "hidden";
}

function readFocused(): boolean {
  try {
    return typeof document !== "undefined" && typeof document.hasFocus === "function"
      ? document.hasFocus()
      : true;
  } catch {
    return true;
  }
}

export function createEngagementTracker(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  initialPageSeq: number,
): EngagementTracker {
  let stopped = false;
  let visible = readVisible();
  let focused = readFocused();
  let active = visible && focused;
  let pageSeq = initialPageSeq;
  let lastTick = nowMonotonic();
  let pageActiveMs = 0;
  let pageInactiveMs = 0;
  let sessionActiveMs = 0;
  let sessionInactiveMs = 0;

  const accumulate = (): void => {
    const now = nowMonotonic();
    const elapsed = Math.max(0, now - lastTick);
    lastTick = now;
    if (active) {
      pageActiveMs += elapsed;
      sessionActiveMs += elapsed;
    } else {
      pageInactiveMs += elapsed;
      sessionInactiveMs += elapsed;
    }
  };

  const snapshotPayload = (trigger: EngagementTrigger): Record<string, unknown> => ({
    state: active ? "active" : "inactive",
    trigger,
    visible,
    focused,
    page_active_ms: Math.round(pageActiveMs),
    page_inactive_ms: Math.round(pageInactiveMs),
    session_active_ms: Math.round(sessionActiveMs),
    session_inactive_ms: Math.round(sessionInactiveMs),
    page_seq: pageSeq,
  });

  const transition = (nextVisible: boolean, nextFocused: boolean, trigger: EngagementTrigger): void => {
    if (stopped) return;
    accumulate();
    const nextActive = nextVisible && nextFocused;
    const stateChanged = nextActive !== active;
    visible = nextVisible;
    focused = nextFocused;
    active = nextActive;
    // Emit only when active/inactive state actually changes (prevents overlap double-events).
    if (!stateChanged) return;
    emit("engagement", snapshotPayload(trigger), Date.now());
  };

  const onVisibilityChange = (): void => {
    const nowVisible = readVisible();
    transition(nowVisible, focused, nowVisible ? "visibility_visible" : "visibility_hidden");
  };

  const onFocus = (): void => {
    transition(visible, true, "window_focus");
  };

  const onBlur = (): void => {
    transition(visible, false, "window_blur");
  };

  const onPageHide = (): void => {
    transition(false, focused, "pagehide");
  };

  const onPageShow = (): void => {
    const nowVisible = readVisible();
    const nowFocused = readFocused();
    transition(nowVisible, nowFocused, "pageshow");
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);

  return {
    onNavigate: (nextPageSeq: number) => {
      if (stopped) return;
      accumulate();
      emit("engagement", snapshotPayload("navigation"), Date.now());
      pageActiveMs = 0;
      pageInactiveMs = 0;
      pageSeq = nextPageSeq;
      lastTick = nowMonotonic();
    },
    getTotals: () => {
      if (!stopped) accumulate();
      return {
        pageActiveMs: Math.round(pageActiveMs),
        pageInactiveMs: Math.round(pageInactiveMs),
        sessionActiveMs: Math.round(sessionActiveMs),
        sessionInactiveMs: Math.round(sessionInactiveMs),
        isActive: active,
      };
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    },
  };
}
