import {
  extractQueueItems,
  isPlainObject,
  MAX_EVENT_NAME_LENGTH,
  MAX_PENDING_ACTIONS,
  MAX_REASON_LENGTH,
  MAX_USER_ID_LENGTH,
  mergeOptions,
  mergeRemoteConfig,
  sanitizeProperties,
  STOP_REASONS,
  validateSetEntry,
  validateString,
} from "./api-validation";
import { fetchRemoteConfig } from "../boot/config";
import { maskSensitiveText, pseudonymizeUserId } from "../masking/privacy";
import { checkPrivacySignals, clearVisitorId, getOrCreateVisitorId, isSampledIn } from "../boot/sampling";
import type {
  ConsentState,
  ReplayFunction,
  ReplaySdkOptions,
  SessionStopReason,
} from "../types";

export { sanitizeProperties } from "./api-validation";

export interface RuntimeSessionLimits {
  maxSessionDurationMs?: number;
}

export interface ReplayApiHooks {
  start(options: ReplaySdkOptions, limits?: RuntimeSessionLimits): boolean;
  stop(reason: SessionStopReason): Promise<void>;
  revokeConsent(): Promise<void>;
  isActive(): boolean;
  getSessionId(): string | null;
  identify(pseudonymousUserId: string, properties?: Record<string, unknown>): void;
  emitCustomEvent(eventName: string, properties?: Record<string, unknown>): void;
  emitUpgrade(reason: string): void;
  canAutoStartOnConsent(): boolean;
  resolveConfigParams?(options: ReplaySdkOptions): { projectKey?: string; apiBaseUrl?: string };
  reportError(error: Error): void;
}

type PendingAction =
  | { kind: "identify"; pseudonymousUserId: string; properties?: Record<string, unknown> }
  | { kind: "event"; eventName: string; properties?: Record<string, unknown> }
  | { kind: "upgrade"; reason: string };

export interface ReplayApiController {
  api: ReplayFunction;
  initialize(existingQueue: unknown, autoStart: boolean): void;
  start(options?: ReplaySdkOptions): void;
  stop(reason?: SessionStopReason): Promise<void>;
  getConsentState(): ConsentState;
}

export function createReplayApiController(hooks: ReplayApiHooks): ReplayApiController {
  let consentState: ConsentState = "unknown";
  let runtimeOptions: ReplaySdkOptions = {};
  let pendingActions: PendingAction[] = [];
  let startedOnce = false;
  let initialized = false;
  let draining = false;
  let pendingStartOptions: ReplaySdkOptions | undefined;
  let explicitStartRequested = false;
  let explicitStopRequested = false;
  let startEpoch = 0;
  let projectDisabled = false;
  let lastSampleRate = 1;
  let lastAllowUpgrade = true;
  let lastRespectDnt = true;
  let sampledOutOptions: ReplaySdkOptions | null = null;
  let sampledOutLimits: RuntimeSessionLimits | undefined;
  let upgradedSession = false;

  const pushPending = (action: PendingAction): void => {
    if (pendingActions.length >= MAX_PENDING_ACTIONS) return;
    pendingActions.push(action);
  };

  const isConsentDenied = (): boolean => consentState === "denied";
  const fail = (message: string): void => hooks.reportError(new Error(message));

  const flushPendingActions = (): void => {
    if (!hooks.isActive() || isConsentDenied()) return;
    const actions = pendingActions.slice();
    pendingActions = [];
    for (let index = 0; index < actions.length; index += 1) {
      const action = actions[index];
      if (isConsentDenied() || !hooks.isActive()) break;
      if (action.kind === "identify") hooks.identify(action.pseudonymousUserId, action.properties);
      else if (action.kind === "event") hooks.emitCustomEvent(action.eventName, action.properties);
      else if (action.kind === "upgrade") hooks.emitUpgrade(action.reason);
    }
  };

  const isPrivacyBlocked = (respectDnt: boolean): boolean =>
    respectDnt && checkPrivacySignals().blocked && consentState !== "granted";

  const finalizeStart = (
    merged: ReplaySdkOptions,
    bypassSampling: boolean,
    limits?: RuntimeSessionLimits,
  ): void => {
    if (isConsentDenied()) {
      fail("Recording cannot start while consent is denied.");
      return;
    }
    if (merged.requireConsent === true && consentState !== "granted") {
      startedOnce = true;
      pendingActions = [];
      return;
    }
    const respectDnt = merged.respectDnt ?? true;
    lastRespectDnt = respectDnt;
    if (isPrivacyBlocked(respectDnt)) {
      pendingActions = [];
      return;
    }
    const sampleRate = merged.sampleRate ?? 1;
    const allowUpgrade = merged.allowUpgrade ?? true;
    lastSampleRate = sampleRate;
    lastAllowUpgrade = allowUpgrade;

    const params = hooks.resolveConfigParams ? hooks.resolveConfigParams(merged) : {};
    const projectKey = params.projectKey ?? merged.projectKey ?? "";
    const sampledIn = bypassSampling || !projectKey
      ? sampleRate > 0
      : isSampledIn(getOrCreateVisitorId(), projectKey, sampleRate);

    if (!sampledIn) {
      sampledOutOptions = merged;
      sampledOutLimits = limits;
      pendingActions = [];
      return;
    }
    sampledOutOptions = null;
    sampledOutLimits = undefined;
    if (hooks.isActive()) return;
    if (hooks.start(merged, limits)) {
      startedOnce = true;
      flushPendingActions();
    }
  };

  const startInternal = (options?: ReplaySdkOptions): void => {
    if (options !== undefined && !isPlainObject(options)) {
      fail("start options must be a plain object.");
      return;
    }
    const merged = mergeOptions(runtimeOptions, options);
    let optionConsent = merged.consent;
    if (typeof optionConsent === "function") {
      try {
        optionConsent = optionConsent();
      } catch {
        fail("Consent callback threw an error; refusing to start recording.");
        return;
      }
    }
    if (optionConsent === false) {
      consentState = "denied";
      pendingActions = [];
      return;
    }
    if (isConsentDenied()) {
      fail("Recording cannot start while consent is denied.");
      return;
    }
    if (optionConsent === true) consentState = "granted";
    if (hooks.isActive()) return;

    if (merged.remoteConfig) {
      const params = hooks.resolveConfigParams ? hooks.resolveConfigParams(merged) : {};
      const projectKey = params.projectKey ?? merged.projectKey;
      const apiBaseUrl = params.apiBaseUrl ?? merged.apiBaseUrl;
      if (!projectKey || !apiBaseUrl) {
        fail("Remote configuration requires projectKey and apiBaseUrl.");
        return;
      }
      const epoch = ++startEpoch;
      void fetchRemoteConfig({ apiBaseUrl, projectKey, timeoutMs: merged.configTimeoutMs }).then((result) => {
        if (epoch !== startEpoch || isConsentDenied() || hooks.isActive()) return;
        if (!result.ok) {
          projectDisabled = true;
          pendingActions = [];
          fail(`Remote configuration unavailable (${result.reason ?? "unknown"}); recording disabled.`);
          return;
        }
        if (!result.config.enabled) {
          projectDisabled = true;
          pendingActions = [];
          return;
        }
        projectDisabled = false;
        const limits = result.config.maxSessionDurationMs !== undefined
          ? { maxSessionDurationMs: result.config.maxSessionDurationMs }
          : undefined;
        finalizeStart(mergeRemoteConfig(merged, result.config), upgradedSession, limits);
      });
      return;
    }

    projectDisabled = false;
    finalizeStart(merged, upgradedSession);
  };

  const stopInternal = (reason?: unknown): Promise<void> => {
    let stopReason: SessionStopReason = "recording_stopped";
    if (reason !== undefined) {
      if (typeof reason !== "string" || !STOP_REASONS.has(reason)) {
        fail(`Invalid stop reason: ${String(reason)}`);
        return Promise.resolve();
      }
      stopReason = reason as SessionStopReason;
    }
    startEpoch += 1;
    pendingActions = [];
    sampledOutOptions = null;
    sampledOutLimits = undefined;
    upgradedSession = false;
    if (stopReason === "logout") {
      delete runtimeOptions.userId;
    }
    if (draining) {
      explicitStartRequested = false;
      explicitStopRequested = true;
      return Promise.resolve();
    }
    return hooks.stop(stopReason);
  };

  const execute = (command: unknown, args: unknown[]): unknown => {
    if (typeof command !== "string" || !command.trim()) {
      fail("Replay command must be a non-empty string.");
      return undefined;
    }
    switch (command) {
      case "identify": {
        const idCheck = validateString(args[0], "userId", MAX_USER_ID_LENGTH);
        if (!idCheck.ok) { fail(idCheck.error); return undefined; }
        const propsCheck = sanitizeProperties(args[1]);
        if (!propsCheck.ok) { fail(propsCheck.error); return undefined; }
        const pseudonymousUserId = pseudonymizeUserId(idCheck.value);
        if (!pseudonymousUserId) { fail("userId must be a non-empty string."); return undefined; }
        if (consentState === "denied") return undefined;
        runtimeOptions.userId = pseudonymousUserId;
        if (hooks.isActive() && !draining) hooks.identify(pseudonymousUserId, propsCheck.value);
        else pushPending({ kind: "identify", pseudonymousUserId, properties: propsCheck.value });
        return undefined;
      }
      case "event": {
        const nameCheck = validateString(args[0], "eventName", MAX_EVENT_NAME_LENGTH);
        if (!nameCheck.ok) { fail(nameCheck.error); return undefined; }
        const propsCheck = sanitizeProperties(args[1]);
        if (!propsCheck.ok) { fail(propsCheck.error); return undefined; }
        if (consentState === "denied") return undefined;
        const safeName = maskSensitiveText(nameCheck.value);
        if (hooks.isActive() && !draining) hooks.emitCustomEvent(safeName, propsCheck.value);
        else if (draining) pushPending({ kind: "event", eventName: safeName, properties: propsCheck.value });
        return undefined;
      }
      case "set": {
        const setCheck = validateSetEntry(args[0], args[1]);
        if (!setCheck.ok) { fail(setCheck.error); return undefined; }
        (runtimeOptions as Record<string, unknown>)[setCheck.key] = setCheck.value;
        return undefined;
      }
      case "consent": {
        if (typeof args[0] !== "boolean") {
          fail("consent requires a boolean value (true or false).");
          return undefined;
        }
        if (!args[0]) {
          startEpoch += 1;
          consentState = "denied";
          pendingActions = [];
          sampledOutOptions = null;
          sampledOutLimits = undefined;
          upgradedSession = false;
          explicitStartRequested = false;
          explicitStopRequested = true;
          if (!draining || hooks.isActive()) void hooks.revokeConsent();
          clearVisitorId();
          return undefined;
        }
        consentState = "granted";
        explicitStopRequested = false;
        if (!draining && !hooks.isActive() && !projectDisabled && (startedOnce || hooks.canAutoStartOnConsent())) {
          startInternal();
        }
        return undefined;
      }
      case "upgrade": {
        const reasonCheck = validateString(args[0], "upgrade reason", MAX_REASON_LENGTH);
        if (!reasonCheck.ok) { fail(reasonCheck.error); return undefined; }
        if (isConsentDenied()) { fail("Session upgrade ignored because consent is denied."); return undefined; }
        if (projectDisabled) { fail("Session upgrade ignored because the project is disabled."); return undefined; }
        if (isPrivacyBlocked(lastRespectDnt)) { fail("Session upgrade ignored due to browser privacy signal."); return undefined; }
        const safeReason = maskSensitiveText(reasonCheck.value);
        if (hooks.isActive() && !draining) {
          hooks.emitUpgrade(safeReason);
        } else if (sampledOutOptions && !draining) {
          if (lastSampleRate <= 0 || !lastAllowUpgrade) {
            fail("Session upgrade blocked by sampling policy.");
            return undefined;
          }
          upgradedSession = true;
          const optionsToStart = sampledOutOptions;
          const limitsToStart = sampledOutLimits;
          sampledOutOptions = null;
          sampledOutLimits = undefined;
          finalizeStart(optionsToStart, true, limitsToStart);
          if (hooks.isActive()) hooks.emitUpgrade(safeReason);
        } else if (draining) {
          pushPending({ kind: "upgrade", reason: safeReason });
        }
        return undefined;
      }
      case "start": {
        const options = args[0];
        if (options !== undefined && !isPlainObject(options)) {
          fail("start options must be a plain object.");
          return undefined;
        }
        if (draining) {
          if (consentState === "denied") {
            fail("Recording cannot start while consent is denied.");
            return undefined;
          }
          explicitStartRequested = true;
          explicitStopRequested = false;
          pendingStartOptions = mergeOptions(pendingStartOptions ?? {}, options);
          return undefined;
        }
        startInternal(options);
        return undefined;
      }
      case "stop":
        return stopInternal(args[0]);
      case "getSessionId":
        return hooks.getSessionId();
      default:
        fail(`Unknown replay command: ${command}`);
        return undefined;
    }
  };

  const api = ((command: unknown, ...args: unknown[]): unknown => execute(command, args)) as ReplayFunction;
  api.q = [];
  api.getSessionId = (): string | null => hooks.getSessionId();

  const initialize = (existingQueue: unknown, autoStart: boolean): void => {
    if (initialized) return;
    initialized = true;
    const queued = extractQueueItems(existingQueue);
    draining = true;
    explicitStartRequested = false;
    explicitStopRequested = false;
    pendingStartOptions = undefined;
    try {
      for (let index = 0; index < queued.length; index += 1) {
        const entry = queued[index];
        if (!entry || typeof entry.length !== "number" || entry.length === 0) {
          fail("Queued replay command must be a non-empty array or Arguments object.");
          continue;
        }
        const args: unknown[] = [];
        for (let argIndex = 1; argIndex < entry.length; argIndex += 1) args.push(entry[argIndex]);
        execute(entry[0], args);
      }
    } finally {
      draining = false;
    }
    if (consentState === "denied" || explicitStopRequested) {
      pendingActions = [];
      return;
    }
    if (explicitStartRequested) { startInternal(pendingStartOptions); return; }
    if (autoStart) { startInternal(); return; }
    pendingActions = pendingActions.filter((action) => action.kind === "identify");
  };

  return {
    api,
    initialize,
    start: startInternal,
    stop: (reason = "logout") => stopInternal(reason),
    getConsentState: () => consentState,
  };
}
