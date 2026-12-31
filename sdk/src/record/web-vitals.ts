import { safePageUrl } from "../masking/privacy";

export type WebVitalName = "LCP" | "CLS" | "INP" | "TTFB";
export type WebVitalRating = "good" | "needs-improvement" | "poor";

export interface WebVitalContext {
  pageUrl: string;
  pageSeq: number;
}

export interface WebVitalsTracker {
  onNavigate(nextContext: WebVitalContext): void;
  stop(): void;
}

interface MetricState {
  id: string;
  value: number | null;
  lastReportedValue: number | null;
  finalized: boolean;
}

const SESSION_WINDOW_GAP_MS = 1_000;
const SESSION_WINDOW_MAX_MS = 5_000;
const MAX_TRACKED_INTERACTIONS = 100;

function randomSuffix(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0].toString(16).padStart(8, "0");
    }
  } catch {
    // Fallback below.
  }
  return Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
}

function makeMetricId(name: WebVitalName, pageSeq: number): string {
  return `v1-${name}-${pageSeq}-${randomSuffix()}`;
}

function createMetricState(name: WebVitalName, pageSeq: number): MetricState {
  return {
    id: makeMetricId(name, pageSeq),
    value: null,
    lastReportedValue: null,
    finalized: false,
  };
}

export function rateWebVital(name: WebVitalName, value: number): WebVitalRating {
  switch (name) {
    case "LCP":
      if (value <= 2_500) return "good";
      if (value <= 4_000) return "needs-improvement";
      return "poor";
    case "CLS":
      if (value <= 0.1) return "good";
      if (value <= 0.25) return "needs-improvement";
      return "poor";
    case "INP":
      if (value <= 200) return "good";
      if (value <= 500) return "needs-improvement";
      return "poor";
    case "TTFB":
      if (value <= 800) return "good";
      if (value <= 1_800) return "needs-improvement";
      return "poor";
  }
}

function roundMetric(name: WebVitalName, value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return name === "CLS"
    ? Math.round(value * 10_000) / 10_000
    : Math.round(value * 10) / 10;
}

function supportsEntryType(entryType: string): boolean {
  try {
    if (typeof PerformanceObserver !== "function") return false;
    const supported = (PerformanceObserver as typeof PerformanceObserver & {
      supportedEntryTypes?: readonly string[];
    }).supportedEntryTypes;
    if (Array.isArray(supported)) {
      return supported.includes(entryType);
    }
    return true;
  } catch {
    return false;
  }
}

function observe(
  entryType: string,
  callback: (entries: PerformanceEntry[]) => void,
  extraOptions?: Record<string, unknown>,
): PerformanceObserver | null {
  if (!supportsEntryType(entryType)) return null;
  try {
    const observer = new PerformanceObserver((list) => {
      try {
        callback(list.getEntries());
      } catch {
        // Never allow observer callbacks to impact host app.
      }
    });
    const opts = extraOptions
      ? ({ type: entryType, buffered: true, ...extraOptions } as PerformanceObserverInit)
      : ({ type: entryType, buffered: true } as PerformanceObserverInit);
    observer.observe(opts);
    return observer;
  } catch {
    return null;
  }
}

function readTtfb(): number | null {
  try {
    if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
      return null;
    }
    const entries = performance.getEntriesByType("navigation") as Array<{
      responseStart?: number;
      activationStart?: number;
    }>;
    const nav = entries?.[0];
    if (!nav || typeof nav.responseStart !== "number" || !Number.isFinite(nav.responseStart)) {
      return null;
    }
    const activationStart =
      typeof nav.activationStart === "number" && Number.isFinite(nav.activationStart)
        ? nav.activationStart
        : 0;
    const value = nav.responseStart - activationStart;
    if (!Number.isFinite(value) || value < 0) return null;
    return value;
  } catch {
    return null;
  }
}

export function createWebVitalsTracker(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  initialContext: WebVitalContext,
): WebVitalsTracker {
  let stopped = false;
  let context: WebVitalContext = {
    pageUrl: safePageUrl(initialContext.pageUrl),
    pageSeq: initialContext.pageSeq,
  };

  let lcp = createMetricState("LCP", context.pageSeq);
  let cls = createMetricState("CLS", context.pageSeq);
  let inp = createMetricState("INP", context.pageSeq);
  let ttfbReported = false;

  // CLS session window state
  let clsSessionValue = 0;
  let clsSessionStart = 0;
  let clsSessionLast = 0;

  // INP interaction tracking (interactionId -> longest duration)
  const interactionDurations = new Map<number, number>();

  const emitMetric = (name: WebVitalName, state: MetricState, force = false): void => {
    if (stopped || state.value === null || !Number.isFinite(state.value)) return;
    if (state.finalized && !force) return;
    const rounded = roundMetric(name, state.value);
    const prev = state.lastReportedValue ?? 0;
    if (state.lastReportedValue !== null && rounded === prev) return;
    const delta = roundMetric(name, Math.max(0, rounded - prev));
    state.lastReportedValue = rounded;
    if (force) state.finalized = true;
    emit("web_vital", {
      name,
      value: rounded,
      delta,
      rating: rateWebVital(name, rounded),
      metric_id: state.id,
      page_url: context.pageUrl,
      page_seq: context.pageSeq,
    });
  };

  const reportPending = (finalize: boolean): void => {
    emitMetric("LCP", lcp, finalize);
    emitMetric("CLS", cls, finalize);
    emitMetric("INP", inp, finalize);
  };

  const updateInpValue = (): void => {
    if (interactionDurations.size === 0) return;
    const values = Array.from(interactionDurations.values()).sort((a, b) => b - a);
    const index = Math.min(Math.floor(values.length / 50), values.length - 1);
    inp.value = values[index];
  };

  const observers: PerformanceObserver[] = [];

  // LCP observer
  const lcpObserver = observe("largest-contentful-paint", (entries) => {
    if (stopped || lcp.finalized) return;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] as PerformanceEntry & {
        renderTime?: number;
        loadTime?: number;
      };
      const candidate = entry.renderTime || entry.loadTime || entry.startTime;
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
        lcp.value = candidate;
      }
    }
  });
  if (lcpObserver) observers.push(lcpObserver);

  // CLS observer (session-window algorithm)
  const clsObserver = observe("layout-shift", (entries) => {
    if (stopped) return;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] as PerformanceEntry & {
        value?: number;
        hadRecentInput?: boolean;
      };
      if (entry.hadRecentInput) continue;
      if (typeof entry.value !== "number" || !Number.isFinite(entry.value) || entry.value < 0) {
        continue;
      }
      const startTime = Number.isFinite(entry.startTime) ? entry.startTime : 0;
      if (
        clsSessionValue > 0 &&
        startTime - clsSessionLast < SESSION_WINDOW_GAP_MS &&
        startTime - clsSessionStart < SESSION_WINDOW_MAX_MS
      ) {
        clsSessionValue += entry.value;
      } else {
        clsSessionValue = entry.value;
        clsSessionStart = startTime;
      }
      clsSessionLast = startTime;
      if (cls.value === null || clsSessionValue > cls.value) {
        cls.value = clsSessionValue;
      }
    }
  });
  if (clsObserver) observers.push(clsObserver);

  // INP observer
  const inpObserver = observe(
    "event",
    (entries) => {
      if (stopped) return;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i] as PerformanceEntry & {
          interactionId?: number;
          duration?: number;
        };
        const interactionId = entry.interactionId;
        const duration = entry.duration;
        if (
          typeof interactionId !== "number" ||
          !Number.isFinite(interactionId) ||
          interactionId <= 0 ||
          typeof duration !== "number" ||
          !Number.isFinite(duration) ||
          duration < 0
        ) {
          continue;
        }
        const existing = interactionDurations.get(interactionId);
        if (existing === undefined || duration > existing) {
          if (existing === undefined && interactionDurations.size >= MAX_TRACKED_INTERACTIONS) {
            // Evict shortest interaction to bound memory while preserving worst outliers.
            let minKey: number | null = null;
            let minVal = Infinity;
            interactionDurations.forEach((val, key) => {
              if (val < minVal) {
                minVal = val;
                minKey = key;
              }
            });
            if (minKey !== null && duration <= minVal) continue;
            if (minKey !== null) interactionDurations.delete(minKey);
          }
          interactionDurations.set(interactionId, duration);
        }
      }
      updateInpValue();
    },
    { durationThreshold: 40 },
  );
  if (inpObserver) observers.push(inpObserver);

  // TTFB (once per initial document navigation)
  if (!ttfbReported) {
    const ttfbValue = readTtfb();
    if (ttfbValue !== null) {
      ttfbReported = true;
      const ttfbState = createMetricState("TTFB", context.pageSeq);
      ttfbState.value = ttfbValue;
      emitMetric("TTFB", ttfbState, true);
    }
  }

  const finalizeLcpOnInput = (): void => {
    if (stopped || lcp.finalized) return;
    emitMetric("LCP", lcp, true);
    removeInputFinalizers();
  };

  const removeInputFinalizers = (): void => {
    window.removeEventListener("keydown", finalizeLcpOnInput, true);
    window.removeEventListener("pointerdown", finalizeLcpOnInput, true);
    window.removeEventListener("click", finalizeLcpOnInput, true);
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (document.visibilityState === "hidden") {
      reportPending(true);
    }
  };

  const onPageHide = (): void => {
    if (stopped) return;
    reportPending(true);
  };

  window.addEventListener("keydown", finalizeLcpOnInput, { capture: true, passive: true });
  window.addEventListener("pointerdown", finalizeLcpOnInput, { capture: true, passive: true });
  window.addEventListener("click", finalizeLcpOnInput, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);

  return {
    onNavigate: (nextContext: WebVitalContext) => {
      if (stopped) return;
      // Finalize previous page metrics before resetting state for the new route.
      reportPending(true);
      context = {
        pageUrl: safePageUrl(nextContext.pageUrl),
        pageSeq: nextContext.pageSeq,
      };
      lcp = createMetricState("LCP", context.pageSeq);
      lcp.finalized = true; // LCP applies to initial document load, not soft SPA navs.
      cls = createMetricState("CLS", context.pageSeq);
      inp = createMetricState("INP", context.pageSeq);
      clsSessionValue = 0;
      clsSessionStart = 0;
      clsSessionLast = 0;
      interactionDurations.clear();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      for (let i = 0; i < observers.length; i += 1) {
        try {
          observers[i].disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      }
      observers.length = 0;
      removeInputFinalizers();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      interactionDurations.clear();
    },
  };
}
