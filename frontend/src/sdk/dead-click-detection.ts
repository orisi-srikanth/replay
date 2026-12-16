import type { ClickTracker } from "./click-tracking";
import type { ReplaySdkOptions } from "./types";

export function startDeadClickDetection(
  clicks: ClickTracker,
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: Pick<ReplaySdkOptions, "deadClick"> = {},
): () => void {
  const responseWindowMs = options.deadClick?.responseWindowMs ?? 600;
  let mutationVersion = 0;
  const observer = new MutationObserver(() => {
    mutationVersion += 1;
  });
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  }
  const timers = new Set<number>();
  const unsubscribe = clicks.subscribe((click) => {
    if (click.interactive || !click.element.isConnected) return;
    if (window.getComputedStyle(click.element).cursor !== "pointer") return;
    const initialMutationVersion = mutationVersion;
    const initialUrl = window.location.href;
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      if (
        click.element.isConnected &&
        mutationVersion === initialMutationVersion &&
        window.location.href === initialUrl
      ) {
        emit("dead_click", {
          x: click.x,
          y: click.y,
          target_tag: click.element.tagName.toLowerCase(),
          heuristic: "pointer-cursor-without-navigation-or-dom-mutation",
        }, click.timestamp);
      }
    }, responseWindowMs);
    timers.add(timer);
  });

  return () => {
    unsubscribe();
    observer.disconnect();
    timers.forEach((timer) => window.clearTimeout(timer));
    timers.clear();
  };
}
