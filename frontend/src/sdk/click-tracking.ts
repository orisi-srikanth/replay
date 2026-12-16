import { isSensitiveElement } from "./privacy";
import type { ClickObservation } from "./types";

export interface ClickTracker {
  subscribe(listener: (click: ClickObservation) => void): () => void;
  stop(): void;
}

export function startClickTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  blockedSelectors: string[] = [],
): ClickTracker {
  const listeners = new Set<(click: ClickObservation) => void>();
  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element) || isSensitiveElement(target, blockedSelectors)) return;
    const element =
      target.closest(
        'a,button,input,select,textarea,[role="button"],[onclick]',
      ) ?? target;
    const interactive = element !== target || element.matches(
      'a,button,input,select,textarea,[role="button"],[onclick]',
    );
    const click: ClickObservation = {
      element,
      x: event.clientX,
      y: event.clientY,
      timestamp: event.timeStamp ? performance.timeOrigin + event.timeStamp : Date.now(),
      interactive,
    };
    emit("click", {
      x: click.x,
      y: click.y,
      target_tag: element.tagName.toLowerCase(),
      interactive,
    }, click.timestamp);
    listeners.forEach((listener) => listener(click));
  };

  document.addEventListener("click", onClick, { capture: true, passive: true });
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => {
      document.removeEventListener("click", onClick, { capture: true });
      listeners.clear();
    },
  };
}
