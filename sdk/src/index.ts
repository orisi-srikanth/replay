import { createReplayApiController, type RuntimeSessionLimits } from "./api/api";
import {
  findScriptElement,
  PROJECT_KEY_PATTERN,
  reportSdkError,
  validateApiBaseUrl,
  validateOptions,
} from "./boot/init-validation";
import {
  buildPageViewPayload,
  startInstrumentation,
  type InstrumentationHandles,
} from "./record/instrumentation";
import { DEFAULT_BLOCKED_SELECTORS, pseudonymizeUserId, shouldExcludePage } from "./masking/privacy";
import {
  createSession,
  getInitialNavigationType,
  trackNavigation,
  type NavigationSource,
} from "./session/session";
import { EventTransport, TRANSPORT_DEFAULTS } from "./transport/transport";
import type { ReplayFunction, ReplaySdkOptions, SessionStopReason } from "./types";

export { validateApiBaseUrl } from "./boot/init-validation";

const RECORDING_HEARTBEAT_INTERVAL_MS = 30_000;

interface SdkController {
  getSessionId(): string;
  identify(pseudonymousUserId: string, properties?: Record<string, unknown>): void;
  emitCustomEvent(eventName: string, properties?: Record<string, unknown>): void;
  emitUpgrade(reason: string): void;
  stop(reason?: SessionStopReason): Promise<void>;
  revokeConsent(): Promise<void>;
}

interface ReplayGlobal {
  start(options?: ReplaySdkOptions): void;
  stop(reason?: SessionStopReason): Promise<void>;
}

declare global {
  interface Window {
    replay?: ReplayFunction;
    BrightconeReplay?: ReplayGlobal;
    __brightconeReplay?: SdkController;
  }
}

function createController(
  options: ReplaySdkOptions,
  script: HTMLScriptElement | null,
  limits?: RuntimeSessionLimits,
): SdkController {
  validateOptions(options);
  const projectKey = options.projectKey ?? script?.dataset.projectKey;
  if (!projectKey || !PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new Error("A valid backend-issued Brightcone project key is required.");
  }
  const rawApiBaseUrl = options.apiBaseUrl ?? script?.dataset.apiBaseUrl;
  if (!rawApiBaseUrl) throw new Error("A Brightcone API base URL is required.");
  const apiBaseUrl = validateApiBaseUrl(rawApiBaseUrl);
  const blockedSelectors = [...DEFAULT_BLOCKED_SELECTORS, ...(options.blockedSelectors ?? [])];
  blockedSelectors.forEach((selector) => {
    try {
      document.querySelector(selector);
    } catch {
      throw new Error(`Invalid blocked selector: ${selector}`);
    }
  });
  options.maskSelectors?.forEach((selector) => {
    try {
      document.querySelector(selector);
    } catch {
      throw new Error(`Invalid mask selector: ${selector}`);
    }
  });
  options.excludedPages?.forEach((path) => {
    if (!path.trim()) throw new Error("Excluded page entries must not be blank.");
  });

  const pseudonymousUserId = pseudonymizeUserId(options.userId);
  const session = createSession(
    Date.now(),
    undefined,
    pseudonymousUserId,
    projectKey,
    limits?.maxSessionDurationMs,
  );
  const transport = new EventTransport({
    projectKey,
    sessionId: session.id,
    getSessionId: () => session.id,
    visitorId: session.visitorId,
    getPageSeq: () => session.getPageSeq(),
    nextBatchSeq: () => session.nextBatchSeq(),
    pseudonymousUserId,
    apiBaseUrl,
    batchSize: options.batchSize ?? TRANSPORT_DEFAULTS.batchSize,
    flushIntervalMs: options.flushIntervalMs ?? TRANSPORT_DEFAULTS.flushIntervalMs,
    maxRetries: options.maxRetries ?? TRANSPORT_DEFAULTS.maxRetries,
    maxPayloadBytes: options.maxPayloadBytes ?? TRANSPORT_DEFAULTS.maxPayloadBytes,
    persistUnsentBatches: true,
    sessionMetadata: session.metadataSent ? undefined : session.metadata,
    onSessionMetadataSent: session.markMetadataSent,
    managePageExit: false,
    onError: (error) => reportSdkError(options, error),
  });

  let active = false;
  let stopped = false;
  let recordingFailed = false;
  let stopPromise: Promise<void> | null = null;
  let handles: InstrumentationHandles | null = null;
  let heartbeatTimer: number | undefined;

  const stopHeartbeat = (): void => {
    if (heartbeatTimer === undefined) return;
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  };

  let teardown: (suppressFlush: boolean, reason: SessionStopReason) => Promise<void>;

  const enforceSessionDuration = (): boolean => {
    if (stopped) return true;
    if (session.isExpired()) {
      void teardown(false, "session_expired");
      return true;
    }
    return false;
  };

  const startHeartbeat = (): void => {
    stopHeartbeat();
    heartbeatTimer = window.setInterval(() => {
      if (enforceSessionDuration()) return;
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
    reportSdkError(options, error);
    handles?.stop();
    handles = null;
    active = false;
  };

  const stopRecordingModules = (reason: SessionStopReason = "recording_stopped"): void => {
    stopHeartbeat();
    if (active && !recordingFailed) transport.enqueue("recording_ended", { reason });
    handles?.stop();
    handles = null;
    active = false;
  };

  const emitPageView = (url: string, navigationType: NavigationSource, referrerUrl?: string): number => {
    const payload = buildPageViewPayload(session, url, navigationType, referrerUrl);
    session.touch();
    transport.enqueue("page_view", payload);
    return typeof payload.page_seq === "number" ? payload.page_seq : session.getPageSeq();
  };

  const startRecordingModules = (
    initialNavType: NavigationSource = getInitialNavigationType(),
    initialReferrer?: string,
  ): void => {
    if (active || stopped) return;
    active = true;
    recordingFailed = false;
    const started = startInstrumentation({
      options,
      session,
      transport,
      apiBaseUrl,
      projectKey,
      blockedSelectors,
      initialNavType,
      initialReferrer,
      enforceSessionDuration,
      onRecordingFailure: failRecording,
      onStarted: startHeartbeat,
      emitPageView,
    });
    if (!started || recordingFailed) {
      started?.stop();
      active = false;
      return;
    }
    handles = started;
  };

  const excludedPages = options.excludedPages ?? [];
  if (!shouldExcludePage(window.location.href, excludedPages)) {
    startRecordingModules(getInitialNavigationType(), document.referrer || undefined);
  }
  const stopNavigation = trackNavigation((url, meta) => {
    if (enforceSessionDuration()) return;
    session.touch();
    if (shouldExcludePage(url, excludedPages)) { stopRecordingModules(); return; }
    const navType = meta?.type ?? "push_state";
    const referrerUrl = meta?.previousUrl;
    if (!active) { startRecordingModules(navType, referrerUrl); return; }
    handles?.resetScrollDepth();
    handles?.resetExcessiveScroll();
    const nextPageSeq = emitPageView(url, navType, referrerUrl);
    handles?.onNavigate(url, nextPageSeq, navType);
  });

  const flushOnPageExit = (): void => {
    session.persist();
    if (active && !recordingFailed) {
      transport.enqueue("recording_paused", { reason: "pagehide" });
      stopHeartbeat();
    }
    void transport.flush(true);
  };
  const flushOnVisibilityHidden = (): void => {
    if (document.visibilityState !== "hidden") return;
    session.persist();
    void transport.flush(true);
  };
  const resumeFromBackForwardCache = (event: PageTransitionEvent): void => {
    if (!event.persisted || !active || stopped || recordingFailed || enforceSessionDuration()) return;
    transport.enqueue("recording_started", { reason: "pageshow" });
    startHeartbeat();
  };

  document.addEventListener("visibilitychange", flushOnVisibilityHidden);
  window.addEventListener("pagehide", flushOnPageExit);
  window.addEventListener("pageshow", resumeFromBackForwardCache);

  teardown = (suppressFlush: boolean, reason: SessionStopReason): Promise<void> => {
    if (stopped) return stopPromise ?? Promise.resolve();
    stopped = true;
    stopHeartbeat();
    if (!suppressFlush) {
      stopRecordingModules(reason);
    } else {
      handles?.stop();
      handles = null;
      active = false;
    }
    stopNavigation();
    document.removeEventListener("visibilitychange", flushOnVisibilityHidden);
    window.removeEventListener("pagehide", flushOnPageExit);
    window.removeEventListener("pageshow", resumeFromBackForwardCache);
    if (window.__brightconeReplay === controller) delete window.__brightconeReplay;
    if (suppressFlush) {
      session.end({ clearVisitor: true });
      stopPromise = transport.discardAndDispose();
    } else {
      session.end({ clearVisitor: false });
      stopPromise = transport.dispose();
    }
    return stopPromise;
  };

  const controller: SdkController = {
    getSessionId: () => session.id,
    identify: (nextUserId: string, properties?: Record<string, unknown>) => {
      if (stopped || enforceSessionDuration()) return;
      session.setUserId(nextUserId);
      transport.setPseudonymousUserId(nextUserId);
      const payload: Record<string, unknown> = { pseudonymous_user_id: nextUserId };
      if (properties !== undefined) payload.properties = properties;
      transport.enqueue("identify", payload);
    },
    emitCustomEvent: (eventName: string, properties?: Record<string, unknown>) => {
      if (stopped || enforceSessionDuration()) return;
      session.touch();
      const payload: Record<string, unknown> = { name: eventName };
      if (properties !== undefined) payload.properties = properties;
      transport.enqueue("custom_event", payload);
    },
    emitUpgrade: (reason: string) => {
      if (stopped || enforceSessionDuration()) return;
      session.touch();
      transport.enqueue("session_upgraded", { reason });
    },
    stop: (reason: SessionStopReason = "logout") => teardown(false, reason),
    revokeConsent: () => teardown(true, "recording_stopped"),
  };
  return controller;
}

function installGlobalApi(script: HTMLScriptElement | null): void {
  const existing = window.replay as (ReplayFunction & { __installed?: boolean }) | undefined;
  if (existing?.__installed && window.BrightconeReplay) return;
  const existingQueue = existing?.__installed ? undefined : existing?.q;

  let lastErrorHandler: ReplaySdkOptions["onError"];
  const apiController = createReplayApiController({
    start: (options, limits) => {
      if (window.__brightconeReplay) return false;
      if (options.onError) lastErrorHandler = options.onError;
      try {
        window.__brightconeReplay = createController(options, script, limits);
        return true;
      } catch (error) {
        reportSdkError(options, error instanceof Error ? error : new Error("SDK initialization failed."));
        return false;
      }
    },
    stop: (reason) => {
      const activeController = window.__brightconeReplay;
      delete window.__brightconeReplay;
      return activeController ? activeController.stop(reason) : Promise.resolve();
    },
    revokeConsent: () => {
      const activeController = window.__brightconeReplay;
      delete window.__brightconeReplay;
      return activeController ? activeController.revokeConsent() : Promise.resolve();
    },
    isActive: () => Boolean(window.__brightconeReplay),
    getSessionId: () => window.__brightconeReplay?.getSessionId() ?? null,
    identify: (nextUserId, properties) => window.__brightconeReplay?.identify(nextUserId, properties),
    emitCustomEvent: (eventName, properties) => window.__brightconeReplay?.emitCustomEvent(eventName, properties),
    emitUpgrade: (reason) => window.__brightconeReplay?.emitUpgrade(reason),
    canAutoStartOnConsent: () => Boolean(script) && script?.dataset.autoStart !== "false",
    resolveConfigParams: (options) => ({
      projectKey: options.projectKey ?? script?.dataset.projectKey,
      apiBaseUrl: options.apiBaseUrl ?? script?.dataset.apiBaseUrl,
    }),
    reportError: (error) => reportSdkError({ onError: lastErrorHandler }, error),
  });

  Object.defineProperty(apiController.api, "__installed", { value: true, enumerable: false, configurable: false });
  window.replay = apiController.api;
  if (!window.BrightconeReplay) {
    window.BrightconeReplay = {
      start: (options = {}) => apiController.start(options),
      stop: (reason = "logout") => apiController.stop(reason),
    };
  }
  if (script?.dataset.remoteConfig === "true") apiController.api("set", "remoteConfig", true);
  if (script?.dataset.networkMonitoring === "true") apiController.api("set", "networkMonitoring", true);
  if (script?.dataset.webVitals === "true") apiController.api("set", "webVitals", true);
  const autoStart = Boolean(script) && script?.dataset.consent !== "false" && script?.dataset.autoStart !== "false";
  apiController.initialize(existingQueue, autoStart);
}

installGlobalApi(findScriptElement());
