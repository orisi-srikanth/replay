export const SCROLL_THROTTLE_MS = 100;

export interface ScrollObservation {
  target: Element | "window";
  targetTag?: string;
  x: number;
  y: number;
  timestamp: number;
  pageSeq?: number;
}

export interface ScrollTracker {
  subscribe(listener: (observation: ScrollObservation) => void): () => void;
  reset(): void;
  stop(): void;
}

function resolveEventTimestamp(event: Event): number {
  if (event.timeStamp > 1e12) return event.timeStamp;
  if (event.timeStamp > 0) return performance.timeOrigin + event.timeStamp;
  return Date.now();
}

function computeDepth(scrollTop: number, clientHeight: number, scrollHeight: number): number {
  if (scrollHeight <= clientHeight) return 100;
  return Math.min(100, Math.round(((scrollTop + clientHeight) / scrollHeight) * 100));
}

export function createScrollTracker(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): ScrollTracker {
  let stopped = false;
  let timer: number | undefined;
  let windowMaxDepth = 0;
  let containerMaxDepth = new WeakMap<Element, number>();
  const pendingTargets = new Map<Element | "window", number>();
  const listeners = new Set<(observation: ScrollObservation) => void>();

  const capturePending = (): void => {
    timer = undefined;
    if (stopped) {
      pendingTargets.clear();
      return;
    }
    const entries = Array.from(pendingTargets.entries());
    pendingTargets.clear();

    for (let index = 0; index < entries.length; index += 1) {
      const [target, timestamp] = entries[index];
      if (target === "window") {
        const documentHeight = Math.max(
          document.documentElement.scrollHeight,
          document.body?.scrollHeight ?? 0,
        );
        const viewportHeight = window.innerHeight;
        const scrollY = window.scrollY;
        const depth = computeDepth(scrollY, viewportHeight, documentHeight);
        const increased = depth > windowMaxDepth;
        windowMaxDepth = Math.max(windowMaxDepth, depth);
        emit(
          "scroll",
          {
            x: window.scrollX,
            y: scrollY,
            depth_percent: depth,
            max_depth_percent: windowMaxDepth,
            document_height: documentHeight,
            viewport_height: viewportHeight,
            new_depth: increased,
          },
          timestamp,
        );
        const observation: ScrollObservation = {
          target: "window",
          x: window.scrollX,
          y: scrollY,
          timestamp,
        };
        listeners.forEach((listener) => listener(observation));
        continue;
      }

      if (!target.isConnected) continue;
      const scrollTop = target.scrollTop;
      const scrollLeft = target.scrollLeft;
      const scrollHeight = target.scrollHeight;
      const clientHeight = target.clientHeight;
      const depth = computeDepth(scrollTop, clientHeight, scrollHeight);
      const prevMax = containerMaxDepth.get(target) ?? 0;
      const increased = depth > prevMax;
      const nextMax = Math.max(prevMax, depth);
      containerMaxDepth.set(target, nextMax);
      const targetTag = target.tagName.toLowerCase();
      emit(
        "scroll",
        {
          x: scrollLeft,
          y: scrollTop,
          depth_percent: depth,
          max_depth_percent: nextMax,
          document_height: scrollHeight,
          viewport_height: clientHeight,
          new_depth: increased,
          target_tag: targetTag,
        },
        timestamp,
      );
      const observation: ScrollObservation = {
        target,
        targetTag,
        x: scrollLeft,
        y: scrollTop,
        timestamp,
      };
      listeners.forEach((listener) => listener(observation));
    }
  };

  const enqueue = (target: Element | "window", event: Event): void => {
    if (stopped) return;
    pendingTargets.set(target, resolveEventTimestamp(event));
    if (timer !== undefined) return;
    timer = window.setTimeout(capturePending, SCROLL_THROTTLE_MS);
  };

  const onWindowScroll = (event: Event): void => {
    enqueue("window", event);
  };

  const onDocumentScroll = (event: Event): void => {
    const rawTarget = event.target;
    if (
      rawTarget instanceof Element &&
      rawTarget !== document.documentElement &&
      rawTarget !== document.body
    ) {
      enqueue(rawTarget, event);
      return;
    }
    enqueue("window", event);
  };

  window.addEventListener("scroll", onWindowScroll, { passive: true });
  document.addEventListener("scroll", onDocumentScroll, { capture: true, passive: true });

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset: () => {
      windowMaxDepth = 0;
      containerMaxDepth = new WeakMap<Element, number>();
      pendingTargets.clear();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      listeners.clear();
      window.removeEventListener("scroll", onWindowScroll);
      document.removeEventListener("scroll", onDocumentScroll, { capture: true });
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      pendingTargets.clear();
    },
  };
}

export function startScrollTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
): () => void {
  return createScrollTracker(emit).stop;
}
