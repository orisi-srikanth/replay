import { buildCssSelector, type ClickTracker } from "./click-tracking";
import type { ReplaySdkOptions } from "../types";

const MAX_PENDING_TIMERS = 20;
const SKIP_DEAD_CLICK_TAGS = new Set([
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "html",
  "body",
]);

function isExcludedFromDeadClick(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (SKIP_DEAD_CLICK_TAGS.has(tag)) return true;
  if (element.hasAttribute("data-inert")) return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  if (element.getAttribute("aria-disabled") === "true") return true;
  try {
    if (element.matches(":disabled")) return true;
  } catch {
    // Ignore unsupported pseudo-class checks.
  }
  const editable = element.getAttribute("contenteditable");
  if (editable !== null && editable.trim().toLowerCase() !== "false") return true;
  if (tag === "a") {
    const target = element.getAttribute("target")?.toLowerCase();
    const href = element.getAttribute("href")?.trim().toLowerCase() ?? "";
    if (
      target === "_blank" ||
      element.hasAttribute("download") ||
      href.startsWith("mailto:") ||
      href.startsWith("tel:") ||
      (
        href === "#" &&
        (
          element.hasAttribute("aria-haspopup") ||
          element.hasAttribute("aria-expanded") ||
          element.hasAttribute("data-toggle") ||
          element.hasAttribute("data-bs-toggle") ||
          element.getAttribute("role")?.toLowerCase() === "button"
        )
      )
    ) {
      return true;
    }
  }
  return false;
}

function looksInteractive(element: Element, clickInteractive: boolean): boolean {
  const tag = element.tagName.toLowerCase();
  if (tag === "button" || tag === "a") return true;
  if (clickInteractive) {
    const role = element.getAttribute("role")?.toLowerCase();
    return role === "button" || role === "link";
  }
  try {
    return window.getComputedStyle(element).cursor === "pointer";
  } catch {
    return false;
  }
}

export function startDeadClickDetection(
  clicks: ClickTracker,
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: Pick<ReplaySdkOptions, "deadClick"> = {},
  getExternalMutationVersion?: () => number,
  getNetworkActivityVersion?: () => number,
): () => void {
  const responseWindowMs = options.deadClick?.responseWindowMs ?? 500;
  let stopped = false;
  let localMutationVersion = 0;
  let fallbackObserver: MutationObserver | null = null;
  let scrollVersion = 0;

  if (!getExternalMutationVersion && typeof MutationObserver === "function" && document.documentElement) {
    fallbackObserver = new MutationObserver(() => {
      localMutationVersion += 1;
    });
    fallbackObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  }

  const readMutationVersion = getExternalMutationVersion ?? (() => localMutationVersion);
  const onScroll = (): void => {
    scrollVersion += 1;
  };
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });

  const timers: number[] = [];
  const unsubscribe = clicks.subscribe((click) => {
    if (stopped || !click.element.isConnected) return;
    if (isExcludedFromDeadClick(click.element)) return;
    if (!looksInteractive(click.element, click.interactive)) return;

    const initialMutationVersion = readMutationVersion();
    const initialNetworkVersion = getNetworkActivityVersion?.() ?? 0;
    const initialScrollVersion = scrollVersion;
    const initialUrl = window.location.href;
    const initialActive = document.activeElement;

    while (timers.length >= MAX_PENDING_TIMERS) {
      const oldest = timers.shift();
      if (oldest !== undefined) window.clearTimeout(oldest);
    }

    const timer = window.setTimeout(() => {
      const idx = timers.indexOf(timer);
      if (idx >= 0) timers.splice(idx, 1);
      if (stopped) return;
      const mutated = readMutationVersion() !== initialMutationVersion;
      const networkFired =
        getNetworkActivityVersion !== undefined &&
        getNetworkActivityVersion() !== initialNetworkVersion;
      const navigated = window.location.href !== initialUrl;
      const scrolled = scrollVersion !== initialScrollVersion;
      const focusChanged = document.activeElement !== initialActive;
      if (
        click.element.isConnected &&
        !mutated &&
        !networkFired &&
        !navigated &&
        !scrolled &&
        !focusChanged
      ) {
        emit(
          "dead_click",
          {
            x: click.x,
            y: click.y,
            target_tag: click.element.tagName.toLowerCase(),
            selector: buildCssSelector(click.element),
            heuristic: click.interactive
              ? "interactive-element-without-response"
              : "pointer-cursor-without-navigation-or-dom-mutation",
          },
          click.timestamp,
        );
      }
    }, responseWindowMs);
    timers.push(timer);
  });

  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    fallbackObserver?.disconnect();
    fallbackObserver = null;
    document.removeEventListener("scroll", onScroll, { capture: true });
    for (let i = 0; i < timers.length; i += 1) {
      window.clearTimeout(timers[i]);
    }
    timers.length = 0;
  };
}
