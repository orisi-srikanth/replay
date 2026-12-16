export const DEFAULT_BLOCKED_SELECTORS = [
  "[data-brightcone-block]",
  'input[type="password"]',
  'input[autocomplete^="cc-"]',
  'input[name*="card" i]',
];

export function isSensitiveElement(
  element: Element,
  blockedSelectors: string[] = DEFAULT_BLOCKED_SELECTORS,
): boolean {
  return (
    element.closest("[data-brightcone-mask]") !== null ||
    blockedSelectors.some((selector) => element.closest(selector) !== null)
  );
}

export function shouldExcludePage(
  value: string,
  excludedPages: string[] = [],
): boolean {
  const url = new URL(value, window.location.href);
  return excludedPages.some((excluded) => {
    if (excluded.startsWith("http://") || excluded.startsWith("https://")) {
      return url.href.startsWith(excluded);
    }
    return url.pathname.startsWith(excluded);
  });
}

export function safePageUrl(value: string): string {
  const url = new URL(value, window.location.href);
  return `${url.origin}${url.pathname}`;
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (
        ["href", "url", "src"].includes(key.toLowerCase()) &&
        typeof child === "string"
      ) {
        try {
          return [key, safePageUrl(child)];
        } catch {
          return [key, "[redacted-url]"];
        }
      }
      return [key, sanitizeValue(child)];
    }),
  );
}

export function sanitizeReplayEvent(value: object): Record<string, unknown> {
  const sanitized = sanitizeValue(value);
  if (typeof sanitized !== "object" || sanitized === null || Array.isArray(sanitized)) {
    throw new Error("rrweb emitted an invalid event.");
  }
  return sanitized as Record<string, unknown>;
}

export function redactErrorText(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const url = new URL(match);
        return `${url.origin}${url.pathname}`;
      } catch {
        return "[redacted-url]";
      }
    })
    .slice(0, 500);
}
