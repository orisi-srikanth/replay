import type { eventWithTime } from "rrweb";
import { startClickTracking } from "./click-tracking";
import { startDeadClickDetection } from "./dead-click-detection";
import { startErrorTracking } from "./error-tracking";
import { DEFAULT_BLOCKED_SELECTORS } from "./privacy";
import { startRageClickDetection } from "./rage-click-detection";
import { startRecording } from "./recording";
import {
  safePageUrl,
  sanitizeReplayEvent,
  shouldExcludePage,
} from "./privacy";
import { createSession, trackNavigation } from "./session";
import { startScrollTracking } from "./scroll-tracking";
import { EventTransport } from "./transport";
import type { ReplaySdkOptions } from "./types";
import { startCursorTracking } from "./cursor-tracking";

const PROJECT_KEY_PATTERN = /^bc_live_[A-Z][A-Z0-9]{22}[0-9]$/;
const RECORDING_HEARTBEAT_INTERVAL_MS = 30_000;

interface SdkController {
  stop(): void;
}

interface ReplayGlobal {
  start(options?: ReplaySdkOptions): void;
  stop(): void;
}

function validateOptions(options: ReplaySdkOptions): void {
  const requireRange = (
    name: string,
    value: number | undefined,
    minimum: number,
    maximum: number,
    integer = true,
  ): void => {
    if (
      value !== undefined &&
      (!Number.isFinite(value) ||
        (integer && !Number.isInteger(value)) ||
        value < minimum ||
        value > maximum)
    ) {
      throw new Error(
        `${name} must be ${integer ? "an integer" : "a number"} between ${minimum} and ${maximum}.`,
      );
    }
  };
  requireRange("batchSize", options.batchSize, 1, 100);
  requireRange("flushIntervalMs", options.flushIntervalMs, 250, 60_000);
  requireRange("maxRetries", options.maxRetries, 0, 5);
  requireRange("maxPayloadBytes", options.maxPayloadBytes, 1_024, 950_000);
  requireRange("rageClick.threshold", options.rageClick?.threshold, 2, 20);
  requireRange("rageClick.intervalMs", options.rageClick?.intervalMs, 100, 10_000);
  requireRange("rageClick.radiusPx", options.rageClick?.radiusPx, 1, 500, false);
  requireRange(
    "deadClick.responseWindowMs",
    options.deadClick?.responseWindowMs,
    100,
    5_000,
  );
}

declare global {
  interface Window {
    BrightconeReplay?: ReplayGlobal;
    __brightconeReplay?: SdkController;
  }
}

function report(options: ReplaySdkOptions, error: Error): void {
  if (options.onError) {
    try {
      options.onError(error);
    } catch (callbackError) {
      console.warn(
        "[Brightcone Replay] The configured error handler failed.",
        callbackError,
      );
    }
    return;
  }
  console.warn(`[Brightcone Replay] ${error.message}`);
}

function createController(options: ReplaySdkOptions, script: HTMLScriptElement): SdkController {
  validateOptions(options);
  const projectKey = options.projectKey ?? script.dataset.projectKey;
  if (!projectKey || !PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new Error("A valid backend-issued Brightcone project key is required.");
  }
  const apiBaseUrl = options.apiBaseUrl ?? script.dataset.apiBaseUrl;
  if (!apiBaseUrl) throw new Error("A Brightcone API base URL is required.");
  const parsedApiBaseUrl = new URL(apiBaseUrl);
  if (
    !["http:", "https:"].includes(parsedApiBaseUrl.protocol) ||
    !parsedApiBaseUrl.hostname ||
    parsedApiBaseUrl.username ||
    parsedApiBaseUrl.password ||
    parsedApiBaseUrl.search ||
    parsedApiBaseUrl.hash
  ) {
    throw new Error("The Brightcone API base URL must be a clean HTTP or HTTPS URL.");
  }
  const blockedSelectors = [
    ...DEFAULT_BLOCKED_SELECTORS,
    ...(options.blockedSelectors ?? []),
  ];
  blockedSelectors.forEach((selector) => document.querySelector(selector));
  options.excludedPages?.forEach((path) => {
    if (!path.trim()) throw new Error("Excluded page entries must not be blank.");
  });
  const session = createSession();
  const transport = new EventTransport({
    projectKey,
    sessionId: session.id,
    apiBaseUrl,
    batchSize: options.batchSize ?? 30,
    flushIntervalMs: options.flushIntervalMs ?? 5_000,
    maxRetries: options.maxRetries ?? 2,
    maxPayloadBytes: options.maxPayloadBytes ?? 900_000,
    sessionMetadata: session.metadataSent ? undefined : session.metadata,
    onSessionMetadataSent: session.markMetadataSent,
    onError: (error) => report(options, error),
  });
  let active = false;
  let stopped = false;
  let recordingFailed = false;
  let stopModules: (() => void) | null = null;
  let heartbeatTimer: number | undefined;

  const stopHeartbeat = (): void => {
    if (heartbeatTimer === undefined) return;
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  };
  const startHeartbeat = (): void => {
    stopHeartbeat();
    heartbeatTimer = window.setInterval(() => {
      if (active && !stopped && !recordingFailed && document.visibilityState !== "hidden") {
        transport.enqueue("recording_heartbeat", {});
      }
    }, RECORDING_HEARTBEAT_INTERVAL_MS);
  };
  const failRecording = (error: Error, errorCode: string): void => {
    if (recordingFailed || stopped) return;
    recordingFailed = true;
    stopHeartbeat();
    transport.enqueue("recording_failed", { error_code: errorCode });
    report(options, error);
    if (stopModules) {
      stopModules();
      stopModules = null;
      active = false;
    }
  };

  const stopRecordingModules = (): void => {
    stopHeartbeat();
    if (active && !recordingFailed) {
      transport.enqueue("recording_ended", { reason: "recording_stopped" });
    }
    stopModules?.();
    stopModules = null;
    active = false;
  };
  const startRecordingModules = (): void => {
    if (active || stopped) return;
    active = true;
    recordingFailed = false;
    const cleanup: Array<() => void> = [];
    const emit = (
      eventType: string,
      data: Record<string, unknown>,
      timestamp?: number,
    ): void => {
      session.touch();
      transport.enqueue(eventType, data, timestamp);
    };
    try {
      cleanup.push(startRecording(
        (event: eventWithTime) => {
          transport.enqueue(`rrweb:${String(event.type)}`, {
            event: sanitizeReplayEvent(event),
            page_url: safePageUrl(window.location.href),
          }, event.timestamp);
        },
        { blockedSelectors },
        (error) => failRecording(error, "rrweb_runtime_error"),
      ));
    } catch (error) {
      active = false;
      failRecording(
        error instanceof Error ? error : new Error("rrweb initialization failed."),
        "rrweb_initialization_error",
      );
      return;
    }
    if (recordingFailed) {
      cleanup.reverse().forEach((stop) => stop());
      active = false;
      return;
    }
    const clicks = startClickTracking(emit, blockedSelectors);
    cleanup.push(() => clicks.stop());
    cleanup.push(startDeadClickDetection(clicks, emit, options));
    cleanup.push(startRageClickDetection(clicks, emit, options));
    cleanup.push(startCursorTracking(emit));
    cleanup.push(startScrollTracking(emit));
    cleanup.push(startErrorTracking(emit));
    stopModules = () => cleanup.reverse().forEach((stop) => stop());
    transport.enqueue("recording_started", {});
    startHeartbeat();
    emit("page_view", { page_url: safePageUrl(window.location.href) });
  };

  const excludedPages = options.excludedPages ?? [];
  if (!shouldExcludePage(window.location.href, excludedPages)) {
    startRecordingModules();
  }
  const stopNavigation = trackNavigation((url) => {
    session.touch();
    if (shouldExcludePage(url, excludedPages)) {
      stopRecordingModules();
      return;
    }
    if (!active) startRecordingModules();
    else transport.enqueue("page_view", { page_url: safePageUrl(url) });
  });
  const flushOnPageExit = (): void => {
    if (active && !recordingFailed) {
      transport.enqueue("recording_ended", { reason: "pagehide" });
      stopHeartbeat();
    }
    void transport.flush(true);
  };
  const resumeFromBackForwardCache = (event: PageTransitionEvent): void => {
    if (!event.persisted || !active || stopped || recordingFailed) return;
    transport.enqueue("recording_started", { reason: "pageshow" });
    startHeartbeat();
  };
  window.addEventListener("pagehide", flushOnPageExit);
  window.addEventListener("pageshow", resumeFromBackForwardCache);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      stopRecordingModules();
      stopNavigation();
      window.removeEventListener("pagehide", flushOnPageExit);
      window.removeEventListener("pageshow", resumeFromBackForwardCache);
      void transport.dispose();
    },
  };
}

function currentScript(): HTMLScriptElement | null {
  const script = document.currentScript;
  return script instanceof HTMLScriptElement ? script : null;
}

function installGlobalApi(script: HTMLScriptElement): void {
  if (window.BrightconeReplay) return;
  const api: ReplayGlobal = {
    start: (options = {}) => {
      if (window.__brightconeReplay) return;
      try {
        let consent = options.consent;
        if (typeof consent === "function") consent = consent();
        if (consent === undefined) consent = script.dataset.consent !== "false";
        if (!consent) return;
        window.__brightconeReplay = createController(options, script);
      } catch (error) {
        report(
          options,
          error instanceof Error ? error : new Error("SDK initialization failed."),
        );
      }
    },
    stop: () => {
      window.__brightconeReplay?.stop();
      delete window.__brightconeReplay;
    },
  };
  window.BrightconeReplay = api;
}

const script = currentScript();
if (script) {
  installGlobalApi(script);
  if (script.dataset.consent !== "false") {
    window.BrightconeReplay?.start();
  }
}
