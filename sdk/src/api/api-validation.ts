import { maskSensitiveText, pseudonymizeUserId, safePageUrl } from "../masking/privacy";
import type {
  RemoteProjectConfig,
  ReplayQueuedCommand,
  ReplaySdkOptions,
} from "../types";

export const MAX_PROPERTY_DEPTH = 4;
export const MAX_PROPERTIES_PER_OBJECT = 50;
export const MAX_ARRAY_LENGTH = 50;
export const MAX_STRING_LENGTH = 500;
export const MAX_EVENT_NAME_LENGTH = 80;
export const MAX_REASON_LENGTH = 120;
export const MAX_USER_ID_LENGTH = 256;
export const MAX_PENDING_ACTIONS = 100;
export const MAX_KEY_LENGTH = 64;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const STOP_REASONS = new Set<string>(["logout", "session_expired", "recording_stopped"]);
const ALLOWED_SET_KEYS = new Set<string>([
  "projectKey",
  "apiBaseUrl",
  "userId",
  "batchSize",
  "flushIntervalMs",
  "maxRetries",
  "maxPayloadBytes",
  "blockedSelectors",
  "maskSelectors",
  "excludedPages",
  "remoteConfig",
  "configTimeoutMs",
  "sampleRate",
  "allowUpgrade",
  "respectDnt",
  "requireConsent",
  "maskingMode",
  "phi",
  "networkMonitoring",
  "webVitals",
]);

const URL_LIKE_KEY = /^(?:url|href|referrer|page_url|src)$/i;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeValue(
  value: unknown,
  key: string,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const truncated = value.slice(0, MAX_STRING_LENGTH);
    if (URL_LIKE_KEY.test(key)) return safePageUrl(truncated);
    return maskSensitiveText(truncated);
  }
  if (typeof value !== "object" || depth >= MAX_PROPERTY_DEPTH) return undefined;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      const limit = Math.min(value.length, MAX_ARRAY_LENGTH);
      for (let index = 0; index < limit; index += 1) {
        const cleaned = sanitizeValue(value[index], key, depth + 1, seen);
        if (cleaned !== undefined) result.push(cleaned);
      }
      return result;
    }
    if (!isPlainObject(value)) return undefined;
    const result: Record<string, unknown> = {};
    const keys = Object.keys(value);
    let kept = 0;
    for (let index = 0; index < keys.length && kept < MAX_PROPERTIES_PER_OBJECT; index += 1) {
      const propKey = keys[index];
      if (!propKey || FORBIDDEN_KEYS.has(propKey)) continue;
      const cleaned = sanitizeValue(value[propKey], propKey, depth + 1, seen);
      if (cleaned !== undefined) {
        result[maskSensitiveText(propKey.slice(0, MAX_KEY_LENGTH))] = cleaned;
        kept += 1;
      }
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function sanitizeProperties(
  raw: unknown,
): { ok: true; value: Record<string, unknown> | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Properties must be a plain object." };
  }
  const cleaned = sanitizeValue(raw, "", 0, new WeakSet<object>());
  return { ok: true, value: isPlainObject(cleaned) ? cleaned : {} };
}

export function validateString(
  raw: unknown,
  label: string,
  maxLength: number,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: `${label} must be a non-empty string.` };
  }
  const trimmed = raw.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!trimmed) return { ok: false, error: `${label} must be a non-empty string.` };
  if (trimmed.length > maxLength) {
    return { ok: false, error: `${label} must not exceed ${maxLength} characters.` };
  }
  return { ok: true, value: trimmed };
}

export function validateSetEntry(
  key: unknown,
  value: unknown,
): { ok: true; key: string; value: unknown } | { ok: false; error: string } {
  const keyCheck = validateString(key, "Setting key", MAX_KEY_LENGTH);
  if (!keyCheck.ok) return keyCheck;
  const settingKey = keyCheck.value;
  if (FORBIDDEN_KEYS.has(settingKey) || !ALLOWED_SET_KEYS.has(settingKey)) {
    return { ok: false, error: `Unsupported setting key: ${settingKey}` };
  }
  if (settingKey === "projectKey" || settingKey === "apiBaseUrl" || settingKey === "userId") {
    const valCheck = validateString(value, settingKey, MAX_USER_ID_LENGTH);
    if (!valCheck.ok) return valCheck;
    return {
      ok: true,
      key: settingKey,
      value: settingKey === "userId" ? pseudonymizeUserId(valCheck.value) : valCheck.value,
    };
  }
  if (settingKey === "blockedSelectors" || settingKey === "maskSelectors" || settingKey === "excludedPages") {
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
      return { ok: false, error: `${settingKey} must be an array of strings.` };
    }
    return { ok: true, key: settingKey, value: value.slice() };
  }
  if (settingKey === "maskingMode") {
    if (value !== "strict" && value !== "inputs" && value !== "off") {
      return { ok: false, error: 'maskingMode must be "strict", "inputs", or "off".' };
    }
    return { ok: true, key: settingKey, value };
  }
  if (
    settingKey === "remoteConfig" ||
    settingKey === "allowUpgrade" ||
    settingKey === "respectDnt" ||
    settingKey === "requireConsent" ||
    settingKey === "phi" ||
    settingKey === "networkMonitoring" ||
    settingKey === "webVitals"
  ) {
    if (typeof value !== "boolean") {
      return { ok: false, error: `${settingKey} must be a boolean.` };
    }
    return { ok: true, key: settingKey, value };
  }
  if (settingKey === "sampleRate") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      return { ok: false, error: "sampleRate must be a number between 0 and 1." };
    }
    return { ok: true, key: settingKey, value };
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${settingKey} must be a finite number.` };
  }
  return { ok: true, key: settingKey, value };
}

export function mergeOptions(base: ReplaySdkOptions, override?: ReplaySdkOptions): ReplaySdkOptions {
  if (!override) return { ...base };
  return {
    ...base,
    ...override,
    blockedSelectors: override.blockedSelectors ?? base.blockedSelectors,
    maskSelectors: override.maskSelectors ?? base.maskSelectors,
    excludedPages: override.excludedPages ?? base.excludedPages,
  };
}

export function extractQueueItems(rawQueue: unknown): ReplayQueuedCommand[] {
  if (!Array.isArray(rawQueue)) return [];
  const snapshot = rawQueue.slice();
  rawQueue.length = 0;
  return snapshot;
}

export function mergeRemoteConfig(
  base: ReplaySdkOptions,
  remote: RemoteProjectConfig,
): ReplaySdkOptions {
  const uniqueStrings = (first?: string[], second?: string[]): string[] | undefined => {
    if (!first && !second) return undefined;
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const list of [first, second]) {
      if (!list) continue;
      for (let index = 0; index < list.length; index += 1) {
        const entry = list[index];
        if (!seen.has(entry)) {
          seen.add(entry);
          combined.push(entry);
        }
      }
    }
    return combined;
  };
  return {
    ...base,
    sampleRate: remote.sampleRate ?? base.sampleRate,
    allowUpgrade: remote.allowUpgrade ?? base.allowUpgrade,
    respectDnt: remote.respectDnt ?? base.respectDnt,
    requireConsent: remote.requireConsent ?? base.requireConsent,
    maskingMode: remote.maskingMode ?? base.maskingMode,
    maskAllInputs: remote.maskAllInputs ?? base.maskAllInputs,
    phi: remote.phi ?? base.phi,
    networkMonitoring: remote.networkMonitoring ?? base.networkMonitoring,
    webVitals: remote.webVitals ?? base.webVitals,
    excessiveScroll: remote.excessiveScroll ?? base.excessiveScroll,
    quickBack: remote.quickBack ?? base.quickBack,
    blockedSelectors: uniqueStrings(base.blockedSelectors, remote.blockedSelectors),
    maskSelectors: uniqueStrings(base.maskSelectors, remote.maskSelectors),
    excludedPages: uniqueStrings(base.excludedPages, remote.excludedPages),
    batchSize: remote.batchSize ?? base.batchSize,
    flushIntervalMs: remote.flushIntervalMs ?? base.flushIntervalMs,
    maxRetries: remote.maxRetries ?? base.maxRetries,
    maxPayloadBytes: remote.maxPayloadBytes ?? base.maxPayloadBytes,
  };
}
