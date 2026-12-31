export type NavigationSource =
  | "navigate"
  | "reload"
  | "back_forward"
  | "prerender"
  | "push_state"
  | "replace_state"
  | "popstate"
  | "hashchange"
  | "turbo";

export interface NavigationEventMeta {
  type: NavigationSource;
  previousUrl: string;
}

const INITIAL_NAV_TYPES = new Set<string>([
  "navigate",
  "reload",
  "back_forward",
  "prerender",
]);

export function getInitialNavigationType(): NavigationSource {
  try {
    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      const entries = performance.getEntriesByType("navigation") as Array<{ type?: string }>;
      const type = entries?.[0]?.type;
      if (type && INITIAL_NAV_TYPES.has(type)) {
        return type as NavigationSource;
      }
    }
  } catch {
    // Fall back to default navigate type.
  }
  return "navigate";
}

export function trackNavigation(
  onNavigate: (url: string, meta?: NavigationEventMeta) => void,
): () => void {
  let stopped = false;
  let lastUrl = window.location.href;
  const notify = (type: NavigationSource): void => {
    if (stopped) return;
    const url = window.location.href;
    if (url === lastUrl) return;
    const previousUrl = lastUrl;
    lastUrl = url;
    onNavigate(url, { type, previousUrl });
  };
  const originalPushState = window.history.pushState;
  const originalReplaceState = window.history.replaceState;
  const wrappedPushState: History["pushState"] = function (
    this: History,
    ...args: Parameters<History["pushState"]>
  ) {
    const result = originalPushState.apply(this, args);
    notify("push_state");
    return result;
  };
  const wrappedReplaceState: History["replaceState"] = function (
    this: History,
    ...args: Parameters<History["replaceState"]>
  ) {
    const result = originalReplaceState.apply(this, args);
    notify("replace_state");
    return result;
  };
  const onPopState = (): void => notify("popstate");
  const onHashChange = (): void => notify("hashchange");
  const onTurboLoad = (): void => notify("turbo");

  window.history.pushState = wrappedPushState;
  window.history.replaceState = wrappedReplaceState;
  window.addEventListener("popstate", onPopState);
  window.addEventListener("hashchange", onHashChange);
  document.addEventListener("turbo:load", onTurboLoad);

  return () => {
    if (stopped) return;
    stopped = true;
    if (window.history.pushState === wrappedPushState) {
      window.history.pushState = originalPushState;
    }
    if (window.history.replaceState === wrappedReplaceState) {
      window.history.replaceState = originalReplaceState;
    }
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("hashchange", onHashChange);
    document.removeEventListener("turbo:load", onTurboLoad);
  };
}
