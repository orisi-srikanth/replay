import { DEFAULT_BLOCKED_SELECTORS, isSensitiveElement } from "../masking/privacy";
import type { ClickObservation } from "../types";

const INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="menuitem"]',
  "[onclick]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const SAFE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "switch",
  "menuitem",
  "option",
  "textbox",
]);

const SAFE_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "date",
  "datetime-local",
  "email",
  "file",
  "hidden",
  "image",
  "month",
  "number",
  "radio",
  "range",
  "reset",
  "search",
  "submit",
  "tel",
  "text",
  "time",
  "url",
  "week",
]);

const SAFE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/;
const SAFE_CLASS_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,30}$/;
const LONG_DIGIT_RUN_PATTERN = /\d{6,}/;
const MAX_SELECTOR_DEPTH = 6;
const TAP_MAX_DURATION_MS = 500;
const TAP_MAX_MOVE_PX = 12;
const TAP_CLICK_DEDUPE_MS = 600;
const TAP_CLICK_DEDUPE_PX = 30;

export interface ClickTracker {
  subscribe(listener: (click: ClickObservation) => void): () => void;
  stop(): void;
}

function resolveEventTimestamp(event: Event): number {
  if (event.timeStamp > 1e12) return event.timeStamp;
  if (event.timeStamp > 0) return performance.timeOrigin + event.timeStamp;
  return Date.now();
}

function isSafeToken(token: string, pattern: RegExp): boolean {
  return (
    pattern.test(token) &&
    !token.includes("@") &&
    !LONG_DIGIT_RUN_PATTERN.test(token)
  );
}

export function buildCssSelector(element: Element): string {
  const segments: string[] = [];
  let current: Element | null = element;
  let depth = 0;

  while (current && depth < MAX_SELECTOR_DEPTH) {
    const tag = current.tagName.toLowerCase();
    const rawId = current.id;
    if (rawId && isSafeToken(rawId, SAFE_ID_PATTERN)) {
      segments.unshift(`${tag}#${rawId}`);
      break;
    }

    let segment = tag;
    const safeClasses: string[] = [];
    if (current.classList && current.classList.length > 0) {
      for (let i = 0; i < current.classList.length && safeClasses.length < 2; i += 1) {
        const cls = current.classList[i];
        if (isSafeToken(cls, SAFE_CLASS_PATTERN)) {
          safeClasses.push(cls);
        }
      }
    }
    if (safeClasses.length > 0) {
      segment += `.${safeClasses.join(".")}`;
    }

    const parent: Element | null = current.parentElement;
    if (parent && safeClasses.length === 0) {
      let index = 1;
      let siblingsOfSameTag = 0;
      const children: HTMLCollection = parent.children;
      for (let i = 0; i < children.length; i += 1) {
        if (children[i].tagName === current.tagName) {
          siblingsOfSameTag += 1;
          if (children[i] === current) index = siblingsOfSameTag;
        }
      }
      if (siblingsOfSameTag > 1) {
        segment += `:nth-of-type(${index})`;
      }
    }

    segments.unshift(segment);
    depth += 1;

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

  return segments.join(" > ");
}

function resolveTarget(event: Event): { target: Element | null; path: Element[] } {
  const rawPath = typeof event.composedPath === "function" ? event.composedPath() : [];
  const path = rawPath.filter((node): node is Element => node instanceof Element);
  const target =
    path[0] ?? (event.target instanceof Element ? event.target : null);
  return { target, path };
}

function findClosestInteractive(target: Element): Element | null {
  try {
    return target.closest(INTERACTIVE_SELECTOR);
  } catch {
    return null;
  }
}

export function startClickTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  blockedSelectors: string[] = [],
): ClickTracker {
  const selectors =
    blockedSelectors.length > 0
      ? [...DEFAULT_BLOCKED_SELECTORS, ...blockedSelectors]
      : DEFAULT_BLOCKED_SELECTORS;
  const listeners = new Set<(click: ClickObservation) => void>();
  let stopped = false;
  let activeTouch: { x: number; y: number; timestamp: number } | null = null;
  let lastTap: { x: number; y: number; timestamp: number } | null = null;

  const recordInteraction = (
    event: Event,
    x: number,
    y: number,
    interaction: "click" | "tap",
  ): void => {
    if (stopped) return;
    const { target, path } = resolveTarget(event);
    if (!target) return;
    if (isSensitiveElement(target, selectors)) return;
    if (path.some((node) => isSensitiveElement(node, selectors))) return;

    const closestInteractive = findClosestInteractive(target);
    const element = closestInteractive ?? target;
    const interactive = Boolean(closestInteractive);
    const timestamp = resolveEventTimestamp(event);
    const click: ClickObservation = {
      element,
      x,
      y,
      timestamp,
      interactive,
    };

    const payload: Record<string, unknown> = {
      x: click.x,
      y: click.y,
      target_tag: element.tagName.toLowerCase(),
      selector: buildCssSelector(element),
      interactive,
      interaction,
    };
    const role = element.getAttribute("role")?.trim().toLowerCase();
    if (role && SAFE_ROLES.has(role)) {
      payload.role = role;
    }
    if (element.tagName.toLowerCase() === "input") {
      const inputType = element.getAttribute("type")?.trim().toLowerCase() ?? "text";
      if (SAFE_INPUT_TYPES.has(inputType)) {
        payload.input_type = inputType;
      }
    }

    emit("click", payload, click.timestamp);
    listeners.forEach((listener) => listener(click));
  };

  const onClick = (event: MouseEvent): void => {
    const timestamp = resolveEventTimestamp(event);
    if (
      lastTap &&
      timestamp - lastTap.timestamp <= TAP_CLICK_DEDUPE_MS &&
      Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= TAP_CLICK_DEDUPE_PX
    ) {
      lastTap = null;
      return;
    }
    recordInteraction(event, event.clientX, event.clientY, "click");
  };

  const onTouchStart = (event: TouchEvent): void => {
    if (stopped || event.touches.length !== 1) {
      activeTouch = null;
      return;
    }
    const touch = event.touches[0];
    activeTouch = {
      x: touch.clientX,
      y: touch.clientY,
      timestamp: resolveEventTimestamp(event),
    };
  };

  const onTouchEnd = (event: TouchEvent): void => {
    if (stopped || !activeTouch || event.changedTouches.length === 0) {
      activeTouch = null;
      return;
    }
    const touch = event.changedTouches[0];
    const timestamp = resolveEventTimestamp(event);
    const duration = timestamp - activeTouch.timestamp;
    const distance = Math.hypot(
      touch.clientX - activeTouch.x,
      touch.clientY - activeTouch.y,
    );
    activeTouch = null;
    if (duration > TAP_MAX_DURATION_MS || distance > TAP_MAX_MOVE_PX) {
      return;
    }
    lastTap = { x: touch.clientX, y: touch.clientY, timestamp };
    recordInteraction(event, touch.clientX, touch.clientY, "tap");
  };

  document.addEventListener("click", onClick, { capture: true, passive: true });
  document.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  document.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      activeTouch = null;
      lastTap = null;
      document.removeEventListener("click", onClick, { capture: true });
      document.removeEventListener("touchstart", onTouchStart, { capture: true });
      document.removeEventListener("touchend", onTouchEnd, { capture: true });
      listeners.clear();
    },
  };
}
