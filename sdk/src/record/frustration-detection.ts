import { buildCssSelector } from "./click-tracking";
import { safePageUrl } from "../masking/privacy";
import type { NavigationSource } from "../session/session";
import type { ScrollObservation, ScrollTracker } from "./scroll-tracking";
import type { ReplaySdkOptions } from "../types";

export const EXCESSIVE_SCROLL_DEFAULTS = {
  directionChanges: 4,
  windowMs: 3_000,
  minDistancePx: 100,
  cooldownMs: 5_000,
  distanceWindowMs: 10_000,
  pageHeightMultiplier: 5,
} as const;

export const EXCESSIVE_SCROLL_BOUNDS = {
  directionChanges: { min: 2, max: 20 },
  windowMs: { min: 500, max: 30_000 },
  minDistancePx: { min: 10, max: 2_000 },
  cooldownMs: { min: 500, max: 60_000 },
} as const;

export const QUICK_BACK_DEFAULTS = {
  windowMs: 7_000,
  cooldownMs: 2_000,
} as const;

export const QUICK_BACK_BOUNDS = {
  windowMs: { min: 500, max: 30_000 },
  cooldownMs: { min: 0, max: 60_000 },
} as const;

const MAX_HISTORY_ENTRIES = 10;
const MAX_REPEAT_KEYS = 50;

interface ScrollTargetState {
  lastY: number | null;
  lastDirection: "up" | "down" | null;
  changes: Array<{ timestamp: number; distancePx: number }>;
  movements: Array<{ timestamp: number; distancePx: number }>;
  scrollCount: number;
  lastEmittedAt: number;
}

function createScrollState(): ScrollTargetState {
  return {
    lastY: null,
    lastDirection: null,
    changes: [],
    movements: [],
    scrollCount: 0,
    lastEmittedAt: -Infinity,
  };
}

export interface ExcessiveScrollDetector {
  reset(): void;
  stop(): void;
}

export function startExcessiveScrollDetection(
  scrollTracker: Pick<ScrollTracker, "subscribe">,
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: Pick<ReplaySdkOptions, "excessiveScroll"> = {},
  getPageSeq?: () => number,
): ExcessiveScrollDetector {
  const directionChangesThreshold =
    options.excessiveScroll?.directionChanges ?? EXCESSIVE_SCROLL_DEFAULTS.directionChanges;
  const windowMs = options.excessiveScroll?.windowMs ?? EXCESSIVE_SCROLL_DEFAULTS.windowMs;
  const minDistancePx =
    options.excessiveScroll?.minDistancePx ?? EXCESSIVE_SCROLL_DEFAULTS.minDistancePx;
  const cooldownMs = options.excessiveScroll?.cooldownMs ?? EXCESSIVE_SCROLL_DEFAULTS.cooldownMs;
  const maxEntries = Math.max(directionChangesThreshold * 3, 20);

  let stopped = false;
  let windowState = createScrollState();
  let containerStates = new WeakMap<Element, ScrollTargetState>();

  const getState = (target: Element | "window"): ScrollTargetState => {
    if (target === "window") return windowState;
    let existing = containerStates.get(target);
    if (!existing) {
      existing = createScrollState();
      containerStates.set(target, existing);
    }
    return existing;
  };

  const unsubscribe = scrollTracker.subscribe((obs: ScrollObservation) => {
    if (stopped) return;
    const state = getState(obs.target);
    if (state.lastY === null) {
      state.lastY = obs.y;
      state.scrollCount = 1;
      return;
    }

    const deltaY = obs.y - state.lastY;
    const absDelta = Math.abs(deltaY);
    if (absDelta < minDistancePx) return;

    state.lastY = obs.y;
    state.scrollCount += 1;
    const direction: "up" | "down" = deltaY > 0 ? "down" : "up";
    const now = obs.timestamp;

    while (state.changes.length > 0 && now - state.changes[0].timestamp > windowMs) {
      state.changes.shift();
    }
    state.movements.push({ timestamp: now, distancePx: absDelta });
    while (
      state.movements.length > 0 &&
      now - state.movements[0].timestamp > EXCESSIVE_SCROLL_DEFAULTS.distanceWindowMs
    ) {
      state.movements.shift();
    }

    if (state.lastDirection !== null && direction !== state.lastDirection) {
      state.changes.push({ timestamp: now, distancePx: absDelta });
      if (state.changes.length > maxEntries) {
        state.changes.shift();
      }
    }
    state.lastDirection = direction;

    const totalWindowDistance = state.movements.reduce((sum, entry) => sum + entry.distancePx, 0);
    const pageHeight =
      obs.target === "window"
        ? Math.max(
            typeof document !== "undefined" ? document.documentElement?.scrollHeight ?? 0 : 0,
            typeof window !== "undefined" ? window.innerHeight || 0 : 0,
          )
        : Math.max(obs.target.scrollHeight || 0, obs.target.clientHeight || 0);
    const exceededDistance =
      pageHeight > 0 &&
      totalWindowDistance > pageHeight * EXCESSIVE_SCROLL_DEFAULTS.pageHeightMultiplier;
    const exceededDirectionChanges = state.changes.length >= directionChangesThreshold;

    if (
      (exceededDirectionChanges || exceededDistance) &&
      now - state.lastEmittedAt >= cooldownMs
    ) {
      const totalDistance = exceededDistance
        ? totalWindowDistance
        : state.changes.reduce((sum, entry) => sum + entry.distancePx, 0);
      state.lastEmittedAt = now;
      const payload: Record<string, unknown> = {
        direction_changes: state.changes.length,
        scroll_count: state.scrollCount,
        window_ms: exceededDistance ? EXCESSIVE_SCROLL_DEFAULTS.distanceWindowMs : windowMs,
        total_distance_px: Math.round(totalDistance),
        reason: exceededDistance ? "distance_exceeded" : "direction_changes",
        target: obs.target === "window" ? "window" : "container",
      };
      if (obs.target !== "window") {
        payload.target_tag = obs.targetTag ?? obs.target.tagName.toLowerCase();
        payload.selector = buildCssSelector(obs.target);
      }
      const pageSeq = obs.pageSeq ?? getPageSeq?.();
      if (typeof pageSeq === "number") {
        payload.page_seq = pageSeq;
      }
      emit("excessive_scroll", payload, now);
      state.changes.length = 0;
      state.movements.length = 0;
      state.scrollCount = 0;
    }
  });

  return {
    reset: () => {
      windowState = createScrollState();
      containerStates = new WeakMap<Element, ScrollTargetState>();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      windowState = createScrollState();
      containerStates = new WeakMap<Element, ScrollTargetState>();
    },
  };
}

export interface QuickBackDetector {
  recordNavigation(
    url: string,
    pageSeq: number,
    navigationType: NavigationSource,
    timestamp?: number,
  ): void;
  stop(): void;
}

interface HistoryEntry {
  urlKey: string;
  pageSeq: number;
  enteredAt: number;
}

export function createQuickBackDetector(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  initialUrl: string,
  initialPageSeq: number,
  options: Pick<ReplaySdkOptions, "quickBack"> = {},
  initialTimestamp = Date.now(),
): QuickBackDetector {
  const windowMs = options.quickBack?.windowMs ?? QUICK_BACK_DEFAULTS.windowMs;
  const cooldownMs = options.quickBack?.cooldownMs ?? QUICK_BACK_DEFAULTS.cooldownMs;

  let stopped = false;
  let lastEmittedAt = -Infinity;
  const history: HistoryEntry[] = [
    {
      urlKey: safePageUrl(initialUrl),
      pageSeq: initialPageSeq,
      enteredAt: initialTimestamp,
    },
  ];
  const repeatCounts = new Map<string, number>();

  return {
    recordNavigation: (
      url: string,
      pageSeq: number,
      navigationType: NavigationSource,
      timestamp = Date.now(),
    ) => {
      if (stopped) return;
      const targetUrlKey = safePageUrl(url);
      if (targetUrlKey === "[blocked-url]") return;

      const current = history[history.length - 1];
      if (!current || targetUrlKey === current.urlKey) return;

      const previous = history.length >= 2 ? history[history.length - 2] : null;
      if (previous && previous.urlKey === targetUrlKey) {
        const dwellMs = Math.max(0, timestamp - current.enteredAt);
        const withinWindow = dwellMs <= windowMs;
        const outsideCooldown = timestamp - lastEmittedAt >= cooldownMs;
        if (withinWindow && outsideCooldown) {
          lastEmittedAt = timestamp;
          const pairKey = `${current.urlKey}->${targetUrlKey}`;
          const nextCount = (repeatCounts.get(pairKey) ?? 0) + 1;
          if (!repeatCounts.has(pairKey) && repeatCounts.size >= MAX_REPEAT_KEYS) {
            const oldestKey = repeatCounts.keys().next().value;
            if (typeof oldestKey === "string") repeatCounts.delete(oldestKey);
          }
          repeatCounts.set(pairKey, nextCount);
          emit(
            "quick_back",
            {
              from_url: current.urlKey,
              to_url: targetUrlKey,
              dwell_ms: Math.round(dwellMs),
              window_ms: windowMs,
              navigation_type: navigationType,
              repeat_count: nextCount,
              from_page_seq: current.pageSeq,
              page_seq: pageSeq,
            },
            timestamp,
          );
        }
        history.pop();
        history[history.length - 1] = {
          urlKey: targetUrlKey,
          pageSeq,
          enteredAt: timestamp,
        };
        return;
      }

      history.push({ urlKey: targetUrlKey, pageSeq, enteredAt: timestamp });
      while (history.length > MAX_HISTORY_ENTRIES) {
        history.shift();
      }
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      history.length = 0;
      repeatCounts.clear();
    },
  };
}
