import { EXCESSIVE_SCROLL_BOUNDS, QUICK_BACK_BOUNDS } from "../record/frustration-detection";
import { TRANSPORT_BOUNDS } from "../transport/transport-utils";
import type { RemoteProjectConfig } from "../types";

export const CONFIG_BOUNDS = {
  maxBlockedSelectors: 50,
  maxExcludedPages: 100,
  minSessionDurationMs: 60_000,
  maxSessionDurationMs: 86_400_000,
  minTimeoutMs: 100,
  maxTimeoutMs: 15_000,
} as const;

function isValidStringArray(value: unknown, maxLength: number, rejectBlank = false): value is string[] {
  if (!Array.isArray(value) || value.length > maxLength) return false;
  return value.every((item) => typeof item === "string" && (!rejectBlank || item.trim().length > 0));
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function normalizeSampleRate(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    return null;
  }
  return value > 1 ? value / 100 : value;
}

export function parseRemoteConfig(raw: unknown): RemoteProjectConfig | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.enabled !== "boolean") return null;

  const config: RemoteProjectConfig = { enabled: record.enabled };

  const sampleRate = record.sampleRate ?? record.sample_rate;
  if (sampleRate !== undefined) {
    const normalized = normalizeSampleRate(sampleRate);
    if (normalized === null) return null;
    config.sampleRate = normalized;
  }

  const boolFields: Array<[keyof RemoteProjectConfig, unknown]> = [
    ["allowUpgrade", record.allowUpgrade ?? record.allow_upgrade],
    ["respectDnt", record.respectDnt ?? record.respect_dnt],
    ["requireConsent", record.requireConsent ?? record.require_consent],
    ["maskAllInputs", record.maskAllInputs ?? record.mask_all_inputs],
    ["phi", record.phi],
    ["networkMonitoring", record.networkMonitoring ?? record.network_monitoring],
    ["webVitals", record.webVitals ?? record.web_vitals],
  ];
  for (let index = 0; index < boolFields.length; index += 1) {
    const [key, val] = boolFields[index];
    if (val !== undefined) {
      if (typeof val !== "boolean") return null;
      (config as unknown as Record<string, unknown>)[key] = val;
    }
  }

  const maskingMode = record.maskingMode ?? record.masking_mode;
  if (maskingMode !== undefined) {
    if (maskingMode !== "strict" && maskingMode !== "inputs" && maskingMode !== "off") return null;
    config.maskingMode = maskingMode;
  }

  const excessiveScroll = record.excessiveScroll ?? record.excessive_scroll;
  if (excessiveScroll !== undefined) {
    if (typeof excessiveScroll !== "object" || excessiveScroll === null || Array.isArray(excessiveScroll)) {
      return null;
    }
    const rawEs = excessiveScroll as Record<string, unknown>;
    const parsedEs: NonNullable<RemoteProjectConfig["excessiveScroll"]> = {};
    const dc = rawEs.directionChanges ?? rawEs.direction_changes;
    if (dc !== undefined) {
      if (!isIntegerInRange(dc, EXCESSIVE_SCROLL_BOUNDS.directionChanges.min, EXCESSIVE_SCROLL_BOUNDS.directionChanges.max)) return null;
      parsedEs.directionChanges = dc;
    }
    const wm = rawEs.windowMs ?? rawEs.window_ms;
    if (wm !== undefined) {
      if (!isIntegerInRange(wm, EXCESSIVE_SCROLL_BOUNDS.windowMs.min, EXCESSIVE_SCROLL_BOUNDS.windowMs.max)) return null;
      parsedEs.windowMs = wm;
    }
    const md = rawEs.minDistancePx ?? rawEs.min_distance_px;
    if (md !== undefined) {
      if (!isIntegerInRange(md, EXCESSIVE_SCROLL_BOUNDS.minDistancePx.min, EXCESSIVE_SCROLL_BOUNDS.minDistancePx.max)) return null;
      parsedEs.minDistancePx = md;
    }
    const cd = rawEs.cooldownMs ?? rawEs.cooldown_ms;
    if (cd !== undefined) {
      if (!isIntegerInRange(cd, EXCESSIVE_SCROLL_BOUNDS.cooldownMs.min, EXCESSIVE_SCROLL_BOUNDS.cooldownMs.max)) return null;
      parsedEs.cooldownMs = cd;
    }
    config.excessiveScroll = parsedEs;
  }

  const quickBack = record.quickBack ?? record.quick_back;
  if (quickBack !== undefined) {
    if (typeof quickBack !== "object" || quickBack === null || Array.isArray(quickBack)) return null;
    const rawQb = quickBack as Record<string, unknown>;
    const parsedQb: NonNullable<RemoteProjectConfig["quickBack"]> = {};
    const wm = rawQb.windowMs ?? rawQb.window_ms;
    if (wm !== undefined) {
      if (!isIntegerInRange(wm, QUICK_BACK_BOUNDS.windowMs.min, QUICK_BACK_BOUNDS.windowMs.max)) return null;
      parsedQb.windowMs = wm;
    }
    const cd = rawQb.cooldownMs ?? rawQb.cooldown_ms;
    if (cd !== undefined) {
      if (!isIntegerInRange(cd, QUICK_BACK_BOUNDS.cooldownMs.min, QUICK_BACK_BOUNDS.cooldownMs.max)) return null;
      parsedQb.cooldownMs = cd;
    }
    config.quickBack = parsedQb;
  }

  const blockedSelectors =
    record.blockedSelectors ??
    record.blocked_selectors ??
    record.blockSelectors ??
    record.block_selectors;
  if (blockedSelectors !== undefined) {
    if (!isValidStringArray(blockedSelectors, CONFIG_BOUNDS.maxBlockedSelectors)) return null;
    config.blockedSelectors = blockedSelectors.slice();
  }

  const maskSelectors = record.maskSelectors ?? record.mask_selectors;
  if (maskSelectors !== undefined) {
    if (!isValidStringArray(maskSelectors, CONFIG_BOUNDS.maxBlockedSelectors, true)) return null;
    config.maskSelectors = maskSelectors.slice();
  }

  const excludedPages = record.excludedPages ?? record.excluded_pages;
  if (excludedPages !== undefined) {
    if (!isValidStringArray(excludedPages, CONFIG_BOUNDS.maxExcludedPages, true)) return null;
    config.excludedPages = excludedPages.slice();
  }

  const intFields: Array<[keyof RemoteProjectConfig, unknown, { min: number; max: number }]> = [
    ["batchSize", record.batchSize ?? record.batch_size, TRANSPORT_BOUNDS.batchSize],
    ["flushIntervalMs", record.flushIntervalMs ?? record.flush_interval_ms, TRANSPORT_BOUNDS.flushIntervalMs],
    ["maxRetries", record.maxRetries ?? record.max_retries, TRANSPORT_BOUNDS.maxRetries],
    ["maxPayloadBytes", record.maxPayloadBytes ?? record.max_payload_bytes, TRANSPORT_BOUNDS.maxPayloadBytes],
    [
      "maxSessionDurationMs",
      record.maxSessionDurationMs ?? record.max_session_duration_ms,
      { min: CONFIG_BOUNDS.minSessionDurationMs, max: CONFIG_BOUNDS.maxSessionDurationMs },
    ],
  ];
  for (let index = 0; index < intFields.length; index += 1) {
    const [key, val, bounds] = intFields[index];
    if (val !== undefined) {
      if (!isIntegerInRange(val, bounds.min, bounds.max)) return null;
      (config as unknown as Record<string, unknown>)[key] = val;
    }
  }

  return config;
}
