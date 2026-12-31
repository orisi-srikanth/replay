import { record, type eventWithTime } from "rrweb";
import { DEFAULT_BLOCKED_SELECTORS, MASKED_SUBTREE_SELECTOR } from "../masking/privacy";
import type { ReplaySdkOptions } from "../types";

export const PERIODIC_FULL_SNAPSHOT_MS = 10 * 60 * 1000;
export const HIDDEN_TAB_RECOVERY_MS = 5 * 60 * 1000;
const SNAPSHOT_DEDUPE_WINDOW_MS = 1_000;

export interface RecordingEventMeta {
  isScheduledSnapshot?: boolean;
}

export function startRecording(
  emit: (event: eventWithTime, meta?: RecordingEventMeta) => void,
  options: Pick<ReplaySdkOptions, "blockedSelectors" | "maskSelectors" | "maskAllInputs" | "maskingMode" | "phi">,
  onError: (error: Error) => void,
): () => void {
  let stopped = false;
  let periodicTimer: number | undefined;
  let hiddenAt: number | null =
    typeof document !== "undefined" && document.visibilityState === "hidden"
      ? Date.now()
      : null;
  let lastFullSnapshotAt = 0;
  let inScheduledSnapshot = false;

  const clearPeriodicTimer = (): void => {
    if (periodicTimer !== undefined) {
      window.clearTimeout(periodicTimer);
      periodicTimer = undefined;
    }
  };

  const schedulePeriodicSnapshot = (delayMs = PERIODIC_FULL_SNAPSHOT_MS): void => {
    clearPeriodicTimer();
    if (stopped) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    periodicTimer = window.setTimeout(() => {
      periodicTimer = undefined;
      if (stopped) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      triggerFullSnapshot();
    }, Math.max(0, delayMs));
  };

  const triggerFullSnapshot = (): void => {
    if (stopped) return;
    const now = Date.now();
    if (lastFullSnapshotAt > 0 && now - lastFullSnapshotAt < SNAPSHOT_DEDUPE_WINDOW_MS) {
      schedulePeriodicSnapshot(PERIODIC_FULL_SNAPSHOT_MS);
      return;
    }
    const takeSnapshot = (record as typeof record & {
      takeFullSnapshot?: (isCheckout?: boolean) => void;
    }).takeFullSnapshot;
    if (typeof takeSnapshot !== "function") {
      schedulePeriodicSnapshot(PERIODIC_FULL_SNAPSHOT_MS);
      return;
    }
    inScheduledSnapshot = true;
    try {
      takeSnapshot(true);
    } catch (error) {
      onError(error instanceof Error ? error : new Error("rrweb full snapshot failed."));
    } finally {
      inScheduledSnapshot = false;
    }
    schedulePeriodicSnapshot(PERIODIC_FULL_SNAPSHOT_MS);
  };

  const onVisibilityChange = (): void => {
    if (stopped || typeof document === "undefined") return;
    if (document.visibilityState === "hidden") {
      if (hiddenAt === null) {
        hiddenAt = Date.now();
      }
      clearPeriodicTimer();
      return;
    }
    if (hiddenAt === null) return;
    const hiddenDuration = Date.now() - hiddenAt;
    hiddenAt = null;
    if (hiddenDuration > HIDDEN_TAB_RECOVERY_MS) {
      triggerFullSnapshot();
      return;
    }
    const elapsed = lastFullSnapshotAt > 0 ? Date.now() - lastFullSnapshotAt : 0;
    schedulePeriodicSnapshot(Math.max(0, PERIODIC_FULL_SNAPSHOT_MS - elapsed));
  };

  const handleEmit = (event: eventWithTime): void => {
    if (stopped) return;
    const isScheduled = inScheduledSnapshot;
    if (event.type === 2) {
      lastFullSnapshotAt = Date.now();
      if (!isScheduled) {
        schedulePeriodicSnapshot(PERIODIC_FULL_SNAPSHOT_MS);
      }
    }
    emit(event, isScheduled ? { isScheduledSnapshot: true } : undefined);
  };

  const effectiveMaskAllInputs =
    options.phi === true || options.maskingMode === "strict"
      ? true
      : options.maskingMode === "off"
        ? false
        : (options.maskAllInputs ?? true);
  const maskTextSelector = [
    MASKED_SUBTREE_SELECTOR,
    ...(options.maskSelectors ?? []),
  ].join(",");

  const stop = record({
    emit: handleEmit,
    maskAllInputs: effectiveMaskAllInputs,
    maskInputOptions: {
      password: true,
      email: true,
      tel: true,
      text: true,
      textarea: true,
      select: true,
      search: true,
      url: true,
      number: true,
      range: true,
      color: true,
      date: true,
      "datetime-local": true,
      time: true,
      month: true,
      week: true,
    },
    maskInputFn: (text) => (text.length > 0 ? "*".repeat(Math.min(text.length, 16)) : ""),
    maskTextSelector,
    maskTextFn: (text) => (text.trim().length > 0 ? text.replace(/\S/g, "*") : text),
    blockSelector: [
      ...DEFAULT_BLOCKED_SELECTORS,
      ...(options.blockedSelectors ?? []),
    ].join(","),
    slimDOMOptions: {
      script: true,
      comment: true,
      headWhitespace: true,
      headMetaHttpEquiv: true,
      headMetaSocial: true,
      headMetaRobots: true,
      headMetaAuthorship: true,
      headMetaVerification: true,
    },
    mousemoveWait: 50,
    inlineStylesheet: true,
    collectFonts: true,
    recordCanvas: false,
    inlineImages: false,
    recordCrossOriginIframes: false,
    errorHandler: (error) => {
      onError(error instanceof Error ? error : new Error("rrweb recording failed."));
    },
  });

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (periodicTimer === undefined && hiddenAt === null) {
    schedulePeriodicSnapshot(PERIODIC_FULL_SNAPSHOT_MS);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    clearPeriodicTimer();
    hiddenAt = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    stop?.();
  };
}
