import type { eventWithTime } from "rrweb";

export const REPLAY_IFRAME_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'",
  "style-src 'unsafe-inline' https: http: data:",
  "font-src https: http: data:",
  "img-src https: http: data: blob:",
].join("; ");

const FORBIDDEN_TAGS = new Set([
  "script",
  "object",
  "embed",
  "applet",
  "base",
  "frame",
  "frameset",
]);
const URL_ATTRS = new Set(["href", "src", "action", "formaction", "poster", "xlink:href"]);
const DANGEROUS_SCHEME_PATTERN = /^(?:javascript|vbscript|data:text\/html)/i;
const INLINE_HANDLER_PATTERN = /^on[a-z]+$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizePlaybackUrl(value: string): string {
  const trimmed = value.trim();
  if (DANGEROUS_SCHEME_PATTERN.test(trimmed)) return "#blocked-url";
  return value;
}

function cleanAttributes(
  attributes: Record<string, unknown>,
  tagName = "",
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(attributes)) {
    const lowerKey = key.toLowerCase();
    if (INLINE_HANDLER_PATTERN.test(lowerKey)) continue;
    if (tagName === "iframe" && (lowerKey === "srcdoc" || lowerKey === "src")) {
      continue;
    }
    if (URL_ATTRS.has(lowerKey) && typeof val === "string") {
      next[key] = sanitizePlaybackUrl(val);
      continue;
    }
    next[key] = val;
  }
  return next;
}

function shouldDropElement(tagName: string, attributes?: Record<string, unknown>): boolean {
  if (FORBIDDEN_TAGS.has(tagName)) return true;
  if (tagName === "meta" && attributes) {
    return Object.keys(attributes).some((key) => key.toLowerCase() === "http-equiv");
  }
  return false;
}

function cleanPlaybackNode(node: unknown): unknown | null {
  if (!isRecord(node)) return node;
  const tagName = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
  const attrs = isRecord(node.attributes) ? node.attributes : undefined;
  if (node.type === 2 && shouldDropElement(tagName, attrs)) {
    return null;
  }
  const next: Record<string, unknown> = { ...node };
  if (attrs) {
    next.attributes = cleanAttributes(attrs, tagName);
  }
  if (Array.isArray(next.childNodes)) {
    next.childNodes = next.childNodes
      .map(cleanPlaybackNode)
      .filter((child) => child !== null);
  }
  return next;
}

export function sanitizePlaybackEvents(events: eventWithTime[]): eventWithTime[] {
  return events.map((event) => {
    if (event.type === 2 && isRecord(event.data) && isRecord(event.data.node)) {
      const cleanedNode = cleanPlaybackNode(event.data.node);
      return {
        ...event,
        data: {
          ...event.data,
          node: cleanedNode ?? { type: 0, childNodes: [] },
        },
      } as eventWithTime;
    }
    if (event.type === 3 && isRecord(event.data) && event.data.source === 0) {
      const nextData: Record<string, unknown> = { ...event.data };
      if (Array.isArray(nextData.adds)) {
        nextData.adds = nextData.adds
          .map((item) => {
            if (!isRecord(item) || !item.node) return item;
            const cleaned = cleanPlaybackNode(item.node);
            return cleaned ? { ...item, node: cleaned } : null;
          })
          .filter((item) => item !== null);
      }
      if (Array.isArray(nextData.attributes)) {
        nextData.attributes = nextData.attributes.map((item) => {
          if (!isRecord(item) || !isRecord(item.attributes)) return item;
          return { ...item, attributes: cleanAttributes(item.attributes) };
        });
      }
      return { ...event, data: nextData } as eventWithTime;
    }
    return event;
  });
}

export function verifyAndHardenReplayIframe(container: HTMLElement): boolean {
  const iframe = container.querySelector<HTMLIFrameElement>(".replayer-wrapper iframe");
  if (!iframe) return false;
  const tokens = Array.from(iframe.sandbox ?? []);
  const attr = iframe.getAttribute("sandbox");
  const validSandbox =
    attr === "allow-same-origin" &&
    (tokens.length === 0 || (tokens.length === 1 && tokens[0] === "allow-same-origin"));
  if (!validSandbox) return false;
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("loading", "lazy");
  return true;
}

export function applyIframeDocumentHardening(container: HTMLElement): void {
  const iframe = container.querySelector<HTMLIFrameElement>(".replayer-wrapper iframe");
  const doc = iframe?.contentDocument;
  if (!doc) return;
  const head = doc.head ?? doc.documentElement;
  if (head && !doc.querySelector('meta[data-brightcone-replay-csp="true"]')) {
    const meta = doc.createElement("meta");
    meta.setAttribute("http-equiv", "Content-Security-Policy");
    meta.setAttribute("content", REPLAY_IFRAME_CSP);
    meta.setAttribute("data-brightcone-replay-csp", "true");
    head.prepend(meta);
  }
  doc.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
    if (img.dataset.brightconeBound) return;
    img.dataset.brightconeBound = "1";
    img.addEventListener("error", () => {
      img.dataset.assetUnavailable = "true";
    });
  });
  doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]').forEach((link) => {
    if (link.dataset.brightconeBound) return;
    link.dataset.brightconeBound = "1";
    link.addEventListener("error", () => {
      link.dataset.assetUnavailable = "true";
    });
  });
}
