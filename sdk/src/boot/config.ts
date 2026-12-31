import { CONFIG_BOUNDS, parseRemoteConfig } from "./config-parser";
import { hashScope } from "../session/session-storage";
import { resolveApiOriginPath } from "../transport/transport-utils";
import type { RemoteProjectConfig } from "../types";

export { CONFIG_BOUNDS, parseRemoteConfig } from "./config-parser";

export const CONFIG_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_CONFIG_TIMEOUT_MS = 3_000;
const CACHE_KEY_PREFIX = "rp_cfg_";

export const SAFE_FALLBACK_CONFIG: RemoteProjectConfig = {
  enabled: false,
  sampleRate: 0,
  allowUpgrade: false,
  respectDnt: true,
  networkMonitoring: false,
  webVitals: false,
};

interface CachedConfigEntry {
  fetchedAt: number;
  config: RemoteProjectConfig;
}

export interface RemoteConfigResult {
  ok: boolean;
  config: RemoteProjectConfig;
  fromCache: boolean;
  reason?: string;
}

const memoryCache = new Map<string, CachedConfigEntry>();
const inFlightRequests = new Map<string, Promise<RemoteConfigResult>>();

export function resolveConfigEndpoint(apiBaseUrl: string, projectKey: string): string {
  const { origin, basePath } = resolveApiOriginPath(apiBaseUrl);
  const encodedKey = encodeURIComponent(projectKey.trim());
  return `${origin}${basePath}/config/${encodedKey}`;
}

function getStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    try {
      return typeof window !== "undefined" ? window.sessionStorage : null;
    } catch {
      return null;
    }
  }
}

function readCachedConfig(cacheKey: string, now: number): RemoteProjectConfig | null {
  const mem = memoryCache.get(cacheKey);
  if (mem) {
    if (now - mem.fetchedAt < CONFIG_CACHE_TTL_MS && now >= mem.fetchedAt) {
      return mem.config;
    }
    memoryCache.delete(cacheKey);
  }
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(cacheKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      storage.removeItem(cacheKey);
      return null;
    }
    const entry = parsed as { fetchedAt?: unknown; config?: unknown };
    if (
      typeof entry.fetchedAt !== "number" ||
      !Number.isFinite(entry.fetchedAt) ||
      now - entry.fetchedAt >= CONFIG_CACHE_TTL_MS ||
      now < entry.fetchedAt
    ) {
      storage.removeItem(cacheKey);
      return null;
    }
    const valid = parseRemoteConfig(entry.config);
    if (!valid) {
      storage.removeItem(cacheKey);
      return null;
    }
    memoryCache.set(cacheKey, { fetchedAt: entry.fetchedAt, config: valid });
    return valid;
  } catch {
    return null;
  }
}

function writeCachedConfig(cacheKey: string, config: RemoteProjectConfig, now: number): void {
  const entry: CachedConfigEntry = { fetchedAt: now, config };
  memoryCache.set(cacheKey, entry);
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(cacheKey, JSON.stringify(entry));
  } catch {
    // Ignore storage quota or privacy-mode errors; memory cache still holds it.
  }
}

export function clearConfigCache(): void {
  memoryCache.clear();
  inFlightRequests.clear();
  const storage = getStorage();
  if (!storage) return;
  try {
    const toRemove: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && key.startsWith(CACHE_KEY_PREFIX)) toRemove.push(key);
    }
    for (let index = 0; index < toRemove.length; index += 1) {
      storage.removeItem(toRemove[index]);
    }
  } catch {
    // Ignore storage errors.
  }
}

export function fetchRemoteConfig(options: {
  apiBaseUrl: string;
  projectKey: string;
  timeoutMs?: number;
  now?: number;
}): Promise<RemoteConfigResult> {
  let endpoint: string;
  try {
    endpoint = resolveConfigEndpoint(options.apiBaseUrl, options.projectKey);
  } catch {
    return Promise.resolve({
      ok: false,
      config: SAFE_FALLBACK_CONFIG,
      fromCache: false,
      reason: "invalid_config_endpoint",
    });
  }

  const now = options.now ?? Date.now();
  const cacheKey = `${CACHE_KEY_PREFIX}${hashScope(endpoint)}`;
  const cached = readCachedConfig(cacheKey, now);
  if (cached) {
    return Promise.resolve({ ok: true, config: cached, fromCache: true });
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing) return existing;

  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs >= CONFIG_BOUNDS.minTimeoutMs
      ? Math.min(options.timeoutMs, CONFIG_BOUNDS.maxTimeoutMs)
      : DEFAULT_CONFIG_TIMEOUT_MS;

  const request = (async (): Promise<RemoteConfigResult> => {
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    let timer: number | undefined;
    if (controller) {
      timer = window.setTimeout(() => controller.abort(), timeoutMs);
    }
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        credentials: "omit",
        headers: { Accept: "application/json" },
        signal: controller?.signal,
      });
      if (!response.ok) {
        return {
          ok: false,
          config: SAFE_FALLBACK_CONFIG,
          fromCache: false,
          reason: `http_${response.status}`,
        };
      }
      const raw: unknown = await response.json();
      const parsed = parseRemoteConfig(raw);
      if (!parsed) {
        return {
          ok: false,
          config: SAFE_FALLBACK_CONFIG,
          fromCache: false,
          reason: "invalid_config_payload",
        };
      }
      writeCachedConfig(cacheKey, parsed, options.now ?? Date.now());
      return { ok: true, config: parsed, fromCache: false };
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      return {
        ok: false,
        config: SAFE_FALLBACK_CONFIG,
        fromCache: false,
        reason: aborted ? "config_timeout" : "config_network_error",
      };
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, request);
  return request;
}
