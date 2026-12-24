const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const configuredReplayBaseUrl = import.meta.env.VITE_REPLAY_API_BASE_URL?.trim();

export function defaultApiBaseUrl(hostname?: string, protocol?: string): string {
  const pageHost =
    hostname ?? (typeof window === "undefined" ? "127.0.0.1" : window.location.hostname);
  const pageProtocol =
    protocol ?? (typeof window === "undefined" ? "http:" : window.location.protocol);
  if (pageProtocol === "https:" && pageHost !== "localhost" && pageHost !== "127.0.0.1") {
    return "/api/v1";
  }
  const apiHost = pageHost === "localhost" || pageHost === "127.0.0.1"
    ? pageHost
    : "127.0.0.1";
  return `http://${apiHost}:8000/api/v1`;
}

export function normalizeApiBaseUrl(value?: string): string {
  const trimmed = (value ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return defaultApiBaseUrl();
  if (trimmed.endsWith("/api/v1")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === "/" || parsed.pathname === "") {
      return `${trimmed}/api/v1`;
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

export function resolveLocalDevApiBaseUrl(
  normalizedUrl: string,
  pageOrigin = typeof window === "undefined" ? "" : window.location.origin,
  isDev = import.meta.env.DEV && import.meta.env.MODE !== "test",
): string {
  if (!isDev || !pageOrigin) return normalizedUrl;
  try {
    const apiUrl = new URL(normalizedUrl);
    const browserUrl = new URL(pageOrigin);
    if (
      isLoopbackHost(apiUrl.hostname) &&
      isLoopbackHost(browserUrl.hostname) &&
      apiUrl.hostname !== browserUrl.hostname
    ) {
      const apiPath = apiUrl.pathname.replace(/\/+$/, "") || "/api/v1";
      return `${browserUrl.origin}${apiPath}`;
    }
  } catch {
    return normalizedUrl;
  }
  return normalizedUrl;
}

export function normalizeReplayApiBaseUrl(
  value?: string,
  fallbackBaseUrl = API_BASE_URL,
): string {
  const stripped = (value ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/ingest\/events$/, "");
  if (stripped) {
    return normalizeApiBaseUrl(stripped);
  }
  if (fallbackBaseUrl.startsWith("/") && typeof window !== "undefined") {
    return `${window.location.origin}${fallbackBaseUrl}`;
  }
  return fallbackBaseUrl;
}

const normalizedConfiguredBaseUrl = normalizeApiBaseUrl(configuredBaseUrl);
export const API_BASE_URL = resolveLocalDevApiBaseUrl(normalizedConfiguredBaseUrl);
export const REPLAY_API_BASE_URL = normalizeReplayApiBaseUrl(
  configuredReplayBaseUrl,
  normalizedConfiguredBaseUrl,
);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function responseError(body: unknown, status: number): ApiError {
  if (isRecord(body) && Array.isArray(body.detail)) {
    const firstError = body.detail.find(isRecord);
    const message =
      firstError && typeof firstError.msg === "string"
        ? firstError.msg
        : `Request failed (${status}).`;
    return new ApiError(message, status, "validation_error");
  }

  if (isRecord(body) && isRecord(body.detail)) {
    const detail = body.detail;
    const code = typeof detail.code === "string" ? detail.code : undefined;
    const message =
      typeof detail.message === "string"
        ? detail.message
        : typeof detail.code === "string"
          ? detail.code
          : `Request failed (${status}).`;
    const firstError = Array.isArray(detail.errors)
      ? detail.errors.find(isRecord)
      : undefined;
    const validationMessage =
      firstError && typeof firstError.message === "string"
        ? ` ${firstError.message}`
        : "";
    return new ApiError(`${message}${validationMessage}`, status, code);
  }

  if (isRecord(body) && typeof body.detail === "string") {
    return new ApiError(body.detail, status);
  }

  return new ApiError(`Request failed (${status}).`, status);
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  accessToken?: string,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
  } catch {
    throw new ApiError(
      `The browser could not reach Brightcone API at ${API_BASE_URL}. Check that FastAPI is running and that CORS allows ${window.location.origin}.`,
      0,
      "api_unavailable",
    );
  }

  const responseText = await response.text();
  let body: unknown;
  if (responseText) {
    try {
      body = JSON.parse(responseText) as unknown;
    } catch {
      throw new ApiError("The Brightcone API returned an invalid response.", response.status);
    }
  }
  if (!response.ok) {
    throw responseError(body, response.status);
  }
  if (response.status === 204 || body === undefined) {
    return undefined as T;
  }
  return body as T;
}
