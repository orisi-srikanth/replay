import { CONFIG_BOUNDS } from "./config-parser";
import { EXCESSIVE_SCROLL_BOUNDS, QUICK_BACK_BOUNDS } from "../record/frustration-detection";
import { TRANSPORT_BOUNDS } from "../transport/transport-utils";
import type { ReplaySdkOptions } from "../types";

// Accepts backend-issued live and test project keys.
export const PROJECT_KEY_PATTERN = /^bc_(?:live|test)_[A-Z][A-Z0-9]{22}[0-9]$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const RAGE_CLICK_BOUNDS = {
  threshold: { min: 2, max: 20 },
  intervalMs: { min: 100, max: 10_000 },
  radiusPx: { min: 1, max: 500 },
} as const;
const DEAD_CLICK_BOUNDS = {
  responseWindowMs: { min: 100, max: 5_000 },
} as const;

export function validateOptions(options: ReplaySdkOptions): void {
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
  requireRange("batchSize", options.batchSize, TRANSPORT_BOUNDS.batchSize.min, TRANSPORT_BOUNDS.batchSize.max);
  requireRange("flushIntervalMs", options.flushIntervalMs, TRANSPORT_BOUNDS.flushIntervalMs.min, TRANSPORT_BOUNDS.flushIntervalMs.max);
  requireRange("maxRetries", options.maxRetries, TRANSPORT_BOUNDS.maxRetries.min, TRANSPORT_BOUNDS.maxRetries.max);
  requireRange("maxPayloadBytes", options.maxPayloadBytes, TRANSPORT_BOUNDS.maxPayloadBytes.min, TRANSPORT_BOUNDS.maxPayloadBytes.max);
  requireRange("sampleRate", options.sampleRate, 0, 1, false);
  requireRange("configTimeoutMs", options.configTimeoutMs, CONFIG_BOUNDS.minTimeoutMs, CONFIG_BOUNDS.maxTimeoutMs);
  requireRange("rageClick.threshold", options.rageClick?.threshold, RAGE_CLICK_BOUNDS.threshold.min, RAGE_CLICK_BOUNDS.threshold.max);
  requireRange("rageClick.intervalMs", options.rageClick?.intervalMs, RAGE_CLICK_BOUNDS.intervalMs.min, RAGE_CLICK_BOUNDS.intervalMs.max);
  requireRange("rageClick.radiusPx", options.rageClick?.radiusPx, RAGE_CLICK_BOUNDS.radiusPx.min, RAGE_CLICK_BOUNDS.radiusPx.max, false);
  requireRange("deadClick.responseWindowMs", options.deadClick?.responseWindowMs, DEAD_CLICK_BOUNDS.responseWindowMs.min, DEAD_CLICK_BOUNDS.responseWindowMs.max);
  requireRange("excessiveScroll.directionChanges", options.excessiveScroll?.directionChanges, EXCESSIVE_SCROLL_BOUNDS.directionChanges.min, EXCESSIVE_SCROLL_BOUNDS.directionChanges.max);
  requireRange("excessiveScroll.windowMs", options.excessiveScroll?.windowMs, EXCESSIVE_SCROLL_BOUNDS.windowMs.min, EXCESSIVE_SCROLL_BOUNDS.windowMs.max);
  requireRange("excessiveScroll.minDistancePx", options.excessiveScroll?.minDistancePx, EXCESSIVE_SCROLL_BOUNDS.minDistancePx.min, EXCESSIVE_SCROLL_BOUNDS.minDistancePx.max);
  requireRange("excessiveScroll.cooldownMs", options.excessiveScroll?.cooldownMs, EXCESSIVE_SCROLL_BOUNDS.cooldownMs.min, EXCESSIVE_SCROLL_BOUNDS.cooldownMs.max);
  requireRange("quickBack.windowMs", options.quickBack?.windowMs, QUICK_BACK_BOUNDS.windowMs.min, QUICK_BACK_BOUNDS.windowMs.max);
  requireRange("quickBack.cooldownMs", options.quickBack?.cooldownMs, QUICK_BACK_BOUNDS.cooldownMs.min, QUICK_BACK_BOUNDS.cooldownMs.max);
}

export function reportSdkError(options: ReplaySdkOptions, error: Error): void {
  if (options.onError) {
    try {
      options.onError(error);
    } catch (callbackError) {
      console.warn("[Brightcone Replay] The configured error handler failed.", callbackError);
    }
    return;
  }
  console.warn(`[Brightcone Replay] ${error.message}`);
}

export function validateApiBaseUrl(
  apiBaseUrl: string,
  pageProtocol = typeof window === "undefined" ? "https:" : window.location.protocol,
): string {
  let parsed: URL;
  try {
    parsed = new URL(apiBaseUrl.trim());
  } catch {
    throw new Error("The Brightcone API base URL must be a valid URL.");
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("The Brightcone API base URL must be a clean HTTP or HTTPS URL.");
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (!isLoopback && parsed.protocol !== "https:") {
    throw new Error("Production Brightcone API base URLs must use HTTPS.");
  }
  if (pageProtocol === "https:" && parsed.protocol !== "https:") {
    throw new Error("HTTPS pages require an HTTPS Brightcone API base URL.");
  }
  return apiBaseUrl.trim();
}

export function findScriptElement(): HTMLScriptElement | null {
  if (document.currentScript instanceof HTMLScriptElement) {
    return document.currentScript;
  }
  const candidate = document.querySelector("script[data-project-key]");
  return candidate instanceof HTMLScriptElement ? candidate : null;
}
