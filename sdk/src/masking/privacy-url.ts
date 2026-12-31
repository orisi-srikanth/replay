const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const EMAIL_TEST_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const JWT_TEST_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*\b/gi;
const BEARER_TEST_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*\b/i;
const PHONE_PATTERN =
  /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
const PHONE_TEST_PATTERN =
  /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;
const SSN_PATTERN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const SSN_TEST_PATTERN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/;
const SECRET_KV_PATTERN =
  /\b(api[_-]?key|password|passwd|secret|access[_-]?token|auth[_-]?token|token|authorization)(\s*[:=]\s*)(["']?)[^\s&"',;]+\3/gi;
const SECRET_KV_TEST_PATTERN =
  /\b(?:api[_-]?key|password|passwd|secret|access[_-]?token|auth[_-]?token|token|authorization)\s*[:=]\s*["']?[^\s&"',;]+/i;

export const ALLOWED_UTM_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
]);

export const SAFE_ASSET_QUERY_PARAMS = new Set([
  "v",
  "ver",
  "version",
  "family",
  "display",
  "subset",
  "text",
  "w",
  "h",
  "width",
  "height",
  "fit",
  "auto",
  "format",
  "fm",
  "q",
  "quality",
  "dpr",
  "s",
  "size",
  "crop",
]);

export const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
export const URL_ATTRS = new Set(["href", "url", "src", "action", "poster", "srcset"]);
export const ASSET_TAGS = new Set(["link", "img", "source", "video", "audio"]);

const MAX_UTM_VALUE_LENGTH = 100;
const MAX_TITLE_LENGTH = 200;
const MAX_ASSET_QUERY_VALUE_LENGTH = 120;
const DANGEROUS_SCHEME_PATTERN = /^(?:javascript|vbscript|data:text\/html)/i;
const CSS_URL_PATTERN = /url\(\s*(['"]?)(https?:\/\/[^'")\s]+)\1\s*\)/gi;
const FALLBACK_BASE_URL = "https://example.invalid/";

function getBaseUrl(): string {
  return typeof window !== "undefined" ? window.location.href : FALLBACK_BASE_URL;
}

export function maskSensitiveText(value: string): string {
  return value
    .replace(EMAIL_PATTERN, "[redacted-email]")
    .replace(JWT_PATTERN, "[redacted-token]")
    .replace(BEARER_PATTERN, "Bearer [redacted-token]")
    .replace(SECRET_KV_PATTERN, "$1$2$3[redacted]$3")
    .replace(SSN_PATTERN, "[redacted-ssn]")
    .replace(PHONE_PATTERN, "[redacted-phone]");
}

export function shouldExcludePage(
  value: string,
  excludedPages: string[] = [],
): boolean {
  let url: URL;
  try {
    url = new URL(value, getBaseUrl());
  } catch {
    return true;
  }
  return excludedPages.some((excluded) => {
    if (excluded.startsWith("http://") || excluded.startsWith("https://")) {
      return url.href.startsWith(excluded);
    }
    const normalized = excluded.endsWith("/") && excluded.length > 1
      ? excluded.slice(0, -1)
      : excluded;
    return url.pathname === normalized || url.pathname.startsWith(`${normalized}/`);
  });
}

export function safePageUrl(value: string): string {
  const trimmed = value.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (DANGEROUS_SCHEME_PATTERN.test(trimmed)) return "[blocked-url]";
  let url: URL;
  try {
    url = new URL(trimmed, getBaseUrl());
  } catch {
    return "[blocked-url]";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "[blocked-url]";
  return `${url.origin}${url.pathname}`;
}

export function extractSafeUtmParams(value: string): Record<string, string> | undefined {
  const trimmed = value.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!trimmed || DANGEROUS_SCHEME_PATTERN.test(trimmed)) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed, getBaseUrl());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const result: Record<string, string> = {};
  let count = 0;
  url.searchParams.forEach((rawVal, rawKey) => {
    const key = rawKey.toLowerCase();
    if (!ALLOWED_UTM_PARAMS.has(key)) return;
    const cleaned = rawVal.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
    if (!cleaned || cleaned.length > MAX_UTM_VALUE_LENGTH) return;
    if (
      EMAIL_TEST_PATTERN.test(cleaned) ||
      JWT_TEST_PATTERN.test(cleaned) ||
      BEARER_TEST_PATTERN.test(cleaned) ||
      SECRET_KV_TEST_PATTERN.test(cleaned) ||
      SSN_TEST_PATTERN.test(cleaned) ||
      PHONE_TEST_PATTERN.test(cleaned)
    ) {
      return;
    }
    result[key] = cleaned;
    count += 1;
  });
  return count > 0 ? result : undefined;
}

export function sanitizeDocumentTitle(rawTitle: string): string | undefined {
  const normalized = rawTitle
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return undefined;
  return maskSensitiveText(normalized).slice(0, MAX_TITLE_LENGTH);
}

export function sanitizeAssetUrl(value: string): string {
  const trimmed = value.replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (DANGEROUS_SCHEME_PATTERN.test(trimmed)) return "[blocked-url]";
  if (/^data:image\/svg\+xml/i.test(trimmed)) return "[blocked-url]";
  if (/^(?:data:(?:image|font)\/|blob:)/i.test(trimmed)) return trimmed;
  if (/^data:/i.test(trimmed)) return "[blocked-url]";
  const url = new URL(trimmed, getBaseUrl());
  const isFontHost = FONT_HOSTS.has(url.hostname.toLowerCase());
  const kept = new URLSearchParams();
  url.searchParams.forEach((paramValue, paramKey) => {
    const key = paramKey.toLowerCase();
    if (key === "text" && !isFontHost) return;
    if (
      SAFE_ASSET_QUERY_PARAMS.has(key) &&
      paramValue.length <= MAX_ASSET_QUERY_VALUE_LENGTH &&
      !EMAIL_TEST_PATTERN.test(paramValue) &&
      !JWT_TEST_PATTERN.test(paramValue)
    ) {
      kept.append(paramKey, paramValue);
    }
  });
  const query = kept.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ""}`;
}

export function sanitizeCssValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return maskSensitiveText(
    value.replace(CSS_URL_PATTERN, (_match, quote: string, rawUrl: string) => {
      try {
        return `url(${quote}${sanitizeAssetUrl(rawUrl)}${quote})`;
      } catch {
        return `url(${quote}[redacted-url]${quote})`;
      }
    }),
  );
}

export function sanitizeSrcSet(value: string): string {
  return value
    .split(",")
    .map((entry) => {
      const parts = entry.trim().split(/\s+/);
      if (!parts[0]) return "";
      try {
        parts[0] = sanitizeAssetUrl(parts[0]);
      } catch {
        parts[0] = "[redacted-url]";
      }
      return parts.join(" ");
    })
    .filter(Boolean)
    .join(", ");
}

export const MAX_ERROR_TEXT_LENGTH = 2_048;

export function redactErrorText(
  value: string,
  maxLength = 500,
): string {
  const safeMax = Math.max(0, Math.min(maxLength, MAX_ERROR_TEXT_LENGTH));
  return maskSensitiveText(
    value.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const url = new URL(match);
        return `${url.origin}${url.pathname}`;
      } catch {
        return "[redacted-url]";
      }
    }),
  ).slice(0, safeMax);
}
