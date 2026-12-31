import {
  ASSET_TAGS,
  maskSensitiveText,
  safePageUrl,
  sanitizeAssetUrl,
  sanitizeCssValue,
  sanitizeSrcSet,
  URL_ATTRS,
} from "./privacy-url";
import { sha256Hex } from "./sha256";

export {
  extractSafeUtmParams,
  maskSensitiveText,
  MAX_ERROR_TEXT_LENGTH,
  redactErrorText,
  safePageUrl,
  sanitizeAssetUrl,
  sanitizeDocumentTitle,
  shouldExcludePage,
} from "./privacy-url";

export const DEFAULT_BLOCKED_SELECTORS = [
  "[data-brightcone-block]",
  "[data-replay-block]",
  'input[type="password"]',
  'input[autocomplete^="cc-"]',
  'input[name*="card" i]',
];

export const MASKED_SUBTREE_SELECTOR = [
  '[contenteditable]:not([contenteditable="false"])',
  '[data-brightcone-mask]:not([data-brightcone-mask="false"])',
  '[data-replay-mask]:not([data-replay-mask="false"])',
  '[data-sensitive]:not([data-sensitive="false"])',
  '[data-private]:not([data-private="false"])',
  '[data-mask]:not([data-mask="false"])',
].join(",");

const MASK_ATTRS = new Set([
  "data-brightcone-mask",
  "data-replay-mask",
  "data-sensitive",
  "data-private",
  "data-mask",
]);

const NON_FORM_VALUE_TAGS = new Set(["li", "meter", "progress", "data", "param", "option", "button"]);
const SENSITIVE_INPUT_TYPES = new Set([
  "password", "email", "tel", "text", "search", "url", "number", "color",
  "date", "datetime-local", "time", "month", "week", "range", "checkbox", "radio",
]);
const SAFE_PSEUDONYM_ID = /^[A-Za-z0-9_-]{4,60}$/;
const MAX_MASKED_INPUT_STARS = 16;
const MAX_SHADOW_WALK_DEPTH = 40;

const PSEUDONYM_HASH_LENGTH = 16;

export function pseudonymizeUserId(rawUserId?: string): string | undefined {
  const trimmed = rawUserId?.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("@") || !SAFE_PSEUDONYM_ID.test(trimmed)) {
    return `usr_${sha256Hex(trimmed.toLowerCase()).slice(0, PSEUDONYM_HASH_LENGTH)}`;
  }
  return trimmed.startsWith("usr_") ? trimmed : `usr_${trimmed}`;
}

function maskTextCharacters(value: string): string {
  return value.trim().length > 0 ? value.replace(/\S/g, "*") : value;
}

function maskInputText(value: string): string {
  return value.length > 0 ? "*".repeat(Math.min(value.length, MAX_MASKED_INPUT_STARS)) : "";
}

function safeMatchesSelector(element: Element, selector: string): boolean {
  try {
    return element.closest(selector) !== null;
  } catch {
    return false;
  }
}

function getShadowAwareChain(element: Element): Element[] {
  const chain: Element[] = [];
  let current: Element | null = element;
  let steps = 0;
  while (current && steps < MAX_SHADOW_WALK_DEPTH) {
    chain.push(current);
    steps += 1;
    if (current.parentElement) {
      current = current.parentElement;
      continue;
    }
    const root = current.getRootNode?.();
    if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
      current = root.host;
      continue;
    }
    break;
  }
  return chain;
}

export function isSensitiveElement(
  element: Element,
  blockedSelectors: string[] = DEFAULT_BLOCKED_SELECTORS,
): boolean {
  const selectors =
    blockedSelectors.length > 0 ? blockedSelectors : DEFAULT_BLOCKED_SELECTORS;
  const chain = getShadowAwareChain(element);
  for (let index = 0; index < chain.length; index += 1) {
    const node = chain[index];
    if (safeMatchesSelector(node, MASKED_SUBTREE_SELECTOR)) return true;
    for (let selIndex = 0; selIndex < selectors.length; selIndex += 1) {
      if (safeMatchesSelector(node, selectors[selIndex])) return true;
    }
  }
  return false;
}

function hasMaskedAttributes(attributes?: Record<string, unknown>): boolean {
  if (!attributes) return false;
  for (const [rawKey, rawVal] of Object.entries(attributes)) {
    const key = rawKey.toLowerCase();
    if (key === "contenteditable") {
      const normalized = typeof rawVal === "string" ? rawVal.trim().toLowerCase() : "";
      if (rawVal === true || normalized !== "false") return true;
    }
    if (MASK_ATTRS.has(key) && String(rawVal).toLowerCase() !== "false") {
      return true;
    }
    if (key === "class" && typeof rawVal === "string") {
      if (/\b(?:rr-mask|rr-block|brightcone-mask|brightcone-block)\b/i.test(rawVal)) {
        return true;
      }
    }
  }
  return false;
}

function mapEntries<T>(
  record: Record<string, T>,
  transform: (key: string, value: T) => unknown,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = transform(key, value);
  }
  return result;
}

function sanitizeAttributeEntry(
  key: string,
  value: unknown,
  tagName?: string,
  insideMasked = false,
): unknown {
  const lowerKey = key.toLowerCase();
  if (lowerKey === "_csstext" || lowerKey === "style") return sanitizeCssValue(value);
  if (
    lowerKey === "value" &&
    (insideMasked ||
      ["input", "textarea", "select"].includes(tagName ?? "") ||
      !tagName ||
      !NON_FORM_VALUE_TAGS.has(tagName))
  ) {
    return typeof value === "string" && value.length > 0 ? "***" : "";
  }
  if (lowerKey === "srcset" && typeof value === "string") return sanitizeSrcSet(value);
  if (URL_ATTRS.has(lowerKey) && typeof value === "string") {
    try {
      const isAsset = tagName ? ASSET_TAGS.has(tagName) : lowerKey === "src" || lowerKey === "poster";
      return isAsset ? sanitizeAssetUrl(value) : safePageUrl(value);
    } catch {
      return "[redacted-url]";
    }
  }
  if (typeof value === "string") {
    return insideMasked ? maskTextCharacters(value) : maskSensitiveText(value);
  }
  return sanitizeGenericValue(value);
}

function sanitizeGenericValue(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeGenericValue(item, key));
  if (typeof value !== "object" || value === null) {
    return typeof value === "string" ? maskSensitiveText(value) : value;
  }
  const record = value as Record<string, unknown>;
  return mapEntries(record, (childKey, child) => {
    const lowerKey = childKey.toLowerCase();
    if (lowerKey === "_csstext" || lowerKey === "style") return sanitizeCssValue(child);
    if (lowerKey === "srcset" && typeof child === "string") return sanitizeSrcSet(child);
    if (URL_ATTRS.has(lowerKey) && typeof child === "string") {
      try {
        const isAsset = lowerKey === "src" || lowerKey === "poster";
        return isAsset ? sanitizeAssetUrl(child) : safePageUrl(child);
      } catch {
        return "[redacted-url]";
      }
    }
    return sanitizeGenericValue(child, childKey);
  });
}

export function createEventSanitizer(): (value: object) => Record<string, unknown> {
  const maskedNodeIds = new Set<number>();
  const nodeTags = new Map<number, string>();

  const cleanNode = (node: unknown, insideStyle = false, insideMasked = false): unknown => {
    if (Array.isArray(node)) {
      return node.map((child) => cleanNode(child, insideStyle, insideMasked));
    }
    if (typeof node !== "object" || node === null) return node;
    const record = node as Record<string, unknown>;
    const tagName = typeof record.tagName === "string" ? record.tagName.toLowerCase() : "";
    if (tagName && typeof record.id === "number") nodeTags.set(record.id, tagName);
    const attrs =
      record.attributes && typeof record.attributes === "object" && !Array.isArray(record.attributes)
        ? (record.attributes as Record<string, unknown>)
        : undefined;
    const isStyleContext = insideStyle || tagName === "style" || record.isStyle === true;
    const isMasked = !isStyleContext && (insideMasked || hasMaskedAttributes(attrs));
    if (isMasked && typeof record.id === "number") maskedNodeIds.add(record.id);

    const next: Record<string, unknown> = { ...record };
    if (typeof next.textContent === "string" && !isStyleContext) {
      next.textContent = isMasked
        ? maskTextCharacters(next.textContent)
        : maskSensitiveText(next.textContent);
    }
    if (attrs) {
      next.attributes = mapEntries(attrs, (attrKey, attrVal) =>
        sanitizeAttributeEntry(attrKey, attrVal, tagName, isMasked),
      );
    }
    if (Array.isArray(next.childNodes)) {
      next.childNodes = next.childNodes.map((child) => cleanNode(child, isStyleContext, isMasked));
    }
    return next;
  };

  const cleanMutation = (data: Record<string, unknown>): Record<string, unknown> => {
    const next: Record<string, unknown> = { ...data };
    if (Array.isArray(next.adds)) {
      next.adds = next.adds.map((item) => {
        if (typeof item !== "object" || item === null) return item;
        const entry = item as Record<string, unknown>;
        const parentMasked =
          typeof entry.parentId === "number" && maskedNodeIds.has(entry.parentId);
        return entry.node ? { ...entry, node: cleanNode(entry.node, false, parentMasked) } : entry;
      });
    }
    if (Array.isArray(next.attributes)) {
      next.attributes = next.attributes.map((item) => {
        if (typeof item !== "object" || item === null) return item;
        const entry = item as Record<string, unknown>;
        const attrMap =
          entry.attributes && typeof entry.attributes === "object" && !Array.isArray(entry.attributes)
            ? (entry.attributes as Record<string, unknown>)
            : undefined;
        if (!attrMap) return entry;
        const nodeId = typeof entry.id === "number" ? entry.id : undefined;
        const rawType = typeof attrMap.type === "string" ? attrMap.type.trim().toLowerCase() : undefined;
        const knownTag =
          (nodeId !== undefined ? nodeTags.get(nodeId) : undefined) ??
          (rawType && SENSITIVE_INPUT_TYPES.has(rawType) ? "input" : undefined);
        const isMasked =
          hasMaskedAttributes(attrMap) || (nodeId !== undefined && maskedNodeIds.has(nodeId));
        if (isMasked && nodeId !== undefined) maskedNodeIds.add(nodeId);
        if (knownTag && nodeId !== undefined) nodeTags.set(nodeId, knownTag);
        return {
          ...entry,
          attributes: mapEntries(attrMap, (attrKey, attrVal) =>
            sanitizeAttributeEntry(attrKey, attrVal, knownTag, isMasked),
          ),
        };
      });
    }
    if (Array.isArray(next.texts)) {
      next.texts = next.texts.map((item) => {
        if (typeof item !== "object" || item === null) return item;
        const entry = item as Record<string, unknown>;
        if (typeof entry.value !== "string") return entry;
        const nodeId = typeof entry.id === "number" ? entry.id : undefined;
        const masked = nodeId !== undefined && maskedNodeIds.has(nodeId);
        return {
          ...entry,
          value: masked ? maskTextCharacters(entry.value) : maskSensitiveText(entry.value),
        };
      });
    }
    if (Array.isArray(next.removes)) {
      for (const item of next.removes) {
        if (typeof item === "object" && item !== null && "id" in item) {
          const removedId = (item as Record<string, unknown>).id;
          if (typeof removedId === "number") {
            maskedNodeIds.delete(removedId);
            nodeTags.delete(removedId);
          }
        }
      }
    }
    return next;
  };

  return (value: object): Record<string, unknown> => {
    const record = value as Record<string, unknown>;
    if (record.type === 2 && typeof record.data === "object" && record.data !== null) {
      maskedNodeIds.clear();
      nodeTags.clear();
      const snapshotData = record.data as Record<string, unknown>;
      return { ...record, data: { ...snapshotData, node: cleanNode(snapshotData.node) } };
    }
    if (record.type === 3 && typeof record.data === "object" && record.data !== null) {
      const incData = record.data as Record<string, unknown>;
      if (incData.source === 0) return { ...record, data: cleanMutation(incData) };
      if (incData.source === 5) {
        const nextData = { ...incData };
        const inputId = typeof nextData.id === "number" ? nextData.id : undefined;
        if (typeof nextData.text === "string" && nextData.text.length > 0) {
          nextData.text = maskInputText(nextData.text);
        }
        if (inputId !== undefined && maskedNodeIds.has(inputId) && typeof nextData.isChecked === "boolean") {
          delete nextData.isChecked;
        }
        return { ...record, data: nextData };
      }
    }
    return sanitizeGenericValue(value) as Record<string, unknown>;
  };
}

export function sanitizeReplayEvent(value: object): Record<string, unknown> {
  return createEventSanitizer()(value);
}
