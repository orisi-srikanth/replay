import { redactErrorText, safePageUrl } from "../masking/privacy";

export interface NetworkMonitoringOptions {
  ignoreUrls?: string[];
}

interface XhrMeta {
  method: string;
  rawUrl: string;
  startedAt: number;
  perfStart: number;
  reported: boolean;
}

const MAX_METHOD_LENGTH = 16;
const MAX_STATUS_TEXT_LENGTH = 100;
const SAFE_METHOD_PATTERN = /^[A-Z-]+$/;

function nowPerf(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function normalizeMethod(raw: unknown): string {
  if (typeof raw !== "string") return "GET";
  const upper = raw.trim().toUpperCase().slice(0, MAX_METHOD_LENGTH);
  return SAFE_METHOD_PATTERN.test(upper) ? upper : "UNKNOWN";
}

function sanitizeNetworkUrl(rawUrl: string): string {
  try {
    return safePageUrl(rawUrl);
  } catch {
    return "[blocked-url]";
  }
}

function shouldIgnoreUrl(rawUrl: string, ignoreUrls: string[]): boolean {
  if (!rawUrl || ignoreUrls.length === 0) return false;
  const sanitized = sanitizeNetworkUrl(rawUrl);
  if (sanitized === "[blocked-url]") return false;
  for (let index = 0; index < ignoreUrls.length; index += 1) {
    const ignored = ignoreUrls[index];
    if (ignored && sanitized.startsWith(ignored)) return true;
  }
  return false;
}

function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) return true;
  if (error && typeof error === "object" && "name" in error) {
    return (error as { name?: unknown }).name === "AbortError";
  }
  return false;
}

export function startNetworkMonitoring(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: NetworkMonitoringOptions = {},
): () => void {
  const ignoreUrls = (options.ignoreUrls ?? []).map((url) => sanitizeNetworkUrl(url)).filter((url) => url !== "[blocked-url]");
  let stopped = false;

  const emitFailure = (details: {
    transport: "fetch" | "xhr";
    category: "http_error" | "network_error" | "timeout";
    method: string;
    rawUrl: string;
    status: number;
    statusText?: string;
    startedAt: number;
    perfStart: number;
  }): void => {
    if (stopped) return;
    try {
      const durationMs = Math.max(0, Math.round(nowPerf() - details.perfStart));
      const payload: Record<string, unknown> = {
        transport: details.transport,
        category: details.category,
        method: details.method,
        url: sanitizeNetworkUrl(details.rawUrl),
        status: details.status,
        duration_ms: durationMs,
      };
      if (typeof details.statusText === "string" && details.statusText.trim()) {
        payload.status_text = redactErrorText(details.statusText.trim(), MAX_STATUS_TEXT_LENGTH);
      }
      emit("network_error", payload, details.startedAt);
    } catch {
      // Never let telemetry errors disrupt application networking.
    }
  };

  // --- Fetch instrumentation ---
  const hasFetch = typeof window !== "undefined" && typeof window.fetch === "function";
  const originalFetch = hasFetch ? window.fetch : null;
  let wrappedFetch: typeof window.fetch | null = null;

  if (originalFetch) {
    wrappedFetch = function (
      this: Window,
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      let method = "GET";
      let rawUrl = "";
      let signal: AbortSignal | null | undefined = init?.signal;
      try {
        if (typeof input === "string") {
          rawUrl = input;
        } else if (typeof URL !== "undefined" && input instanceof URL) {
          rawUrl = input.href;
        } else if (typeof Request !== "undefined" && input instanceof Request) {
          rawUrl = input.url;
          method = normalizeMethod(input.method);
          if (!signal) signal = input.signal;
        }
        if (init?.method) {
          method = normalizeMethod(init.method);
        }
      } catch {
        // Proceed with defaults; never break fetch.
      }

      const ignored = stopped || shouldIgnoreUrl(rawUrl, ignoreUrls);
      const startedAt = Date.now();
      const perfStart = nowPerf();
      const promise = originalFetch.call(this, input, init);

      if (!ignored && promise && typeof promise.then === "function") {
        promise.then(
          (response) => {
            if (stopped || !response || response.status < 400) return;
            emitFailure({
              transport: "fetch",
              category: "http_error",
              method,
              rawUrl,
              status: response.status,
              statusText: response.statusText,
              startedAt,
              perfStart,
            });
          },
          (error) => {
            if (stopped || isAbortError(error, signal)) return;
            emitFailure({
              transport: "fetch",
              category: "network_error",
              method,
              rawUrl,
              status: 0,
              startedAt,
              perfStart,
            });
          },
        );
      }

      return promise;
    } as typeof window.fetch;
    window.fetch = wrappedFetch;
  }

  // --- XMLHttpRequest instrumentation ---
  const hasXhr = typeof XMLHttpRequest === "function" && Boolean(XMLHttpRequest.prototype);
  const originalOpen = hasXhr ? XMLHttpRequest.prototype.open : null;
  const originalSend = hasXhr ? XMLHttpRequest.prototype.send : null;
  let wrappedOpen: typeof XMLHttpRequest.prototype.open | null = null;
  let wrappedSend: typeof XMLHttpRequest.prototype.send | null = null;
  const xhrMeta = new WeakMap<XMLHttpRequest, XhrMeta>();

  if (originalOpen && originalSend) {
    wrappedOpen = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      try {
        const rawUrl = typeof url === "string" ? url : url ? String(url) : "";
        xhrMeta.set(this, {
          method: normalizeMethod(method),
          rawUrl,
          startedAt: 0,
          perfStart: 0,
          reported: false,
        });
      } catch {
        // Never break XHR open.
      }
      return (originalOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
    } as typeof XMLHttpRequest.prototype.open;

    wrappedSend = function (
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      const meta = xhrMeta.get(this);
      if (meta && !stopped && !shouldIgnoreUrl(meta.rawUrl, ignoreUrls)) {
        meta.startedAt = Date.now();
        meta.perfStart = nowPerf();
        meta.reported = false;
        const xhr = this;

        const cleanupListeners = (): void => {
          xhr.removeEventListener("error", onError);
          xhr.removeEventListener("timeout", onTimeout);
          xhr.removeEventListener("abort", onAbort);
          xhr.removeEventListener("loadend", onLoadEnd);
        };

        const onAbort = (): void => {
          meta.reported = true;
          cleanupListeners();
        };

        const onError = (): void => {
          if (meta.reported || stopped) return;
          meta.reported = true;
          emitFailure({
            transport: "xhr",
            category: "network_error",
            method: meta.method,
            rawUrl: meta.rawUrl,
            status: 0,
            startedAt: meta.startedAt,
            perfStart: meta.perfStart,
          });
        };

        const onTimeout = (): void => {
          if (meta.reported || stopped) return;
          meta.reported = true;
          emitFailure({
            transport: "xhr",
            category: "timeout",
            method: meta.method,
            rawUrl: meta.rawUrl,
            status: 0,
            startedAt: meta.startedAt,
            perfStart: meta.perfStart,
          });
        };

        const onLoadEnd = (): void => {
          try {
            if (!meta.reported && !stopped && xhr.status >= 400) {
              meta.reported = true;
              emitFailure({
                transport: "xhr",
                category: "http_error",
                method: meta.method,
                rawUrl: meta.rawUrl,
                status: xhr.status,
                statusText: xhr.statusText,
                startedAt: meta.startedAt,
                perfStart: meta.perfStart,
              });
            }
          } finally {
            cleanupListeners();
          }
        };

        xhr.addEventListener("error", onError);
        xhr.addEventListener("timeout", onTimeout);
        xhr.addEventListener("abort", onAbort);
        xhr.addEventListener("loadend", onLoadEnd);
      }

      return originalSend.call(this, body);
    };

    XMLHttpRequest.prototype.open = wrappedOpen;
    XMLHttpRequest.prototype.send = wrappedSend;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    if (wrappedFetch && originalFetch && window.fetch === wrappedFetch) {
      window.fetch = originalFetch;
    }
    if (wrappedOpen && originalOpen && XMLHttpRequest.prototype.open === wrappedOpen) {
      XMLHttpRequest.prototype.open = originalOpen;
    }
    if (wrappedSend && originalSend && XMLHttpRequest.prototype.send === wrappedSend) {
      XMLHttpRequest.prototype.send = originalSend;
    }
  };
}
