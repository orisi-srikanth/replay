import type { eventWithTime } from "rrweb";
import { isObjectRecord } from "./format";

export interface CursorSample {
  offsetMs: number;
  x: number;
  y: number;
}

const POINTER_MOVE_SOURCES = new Set([1, 6, 12]);

/**
 * Extracts a chronologically sorted list of recorded pointer positions from
 * rrweb incremental snapshot events (MouseMove, TouchMove, Drag).
 */
export function extractCursorTimeline(
  events: eventWithTime[],
  startTimeMs: number,
): CursorSample[] {
  const samples: CursorSample[] = [];
  for (const event of events) {
    if (event.type !== 3 || !isObjectRecord(event.data)) continue;
    const data = event.data as Record<string, unknown>;
    const source = data.source;
    if (typeof source !== "number" || !POINTER_MOVE_SOURCES.has(source)) continue;
    const positions = data.positions;
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (!isObjectRecord(pos)) continue;
      if (typeof pos.x !== "number" || typeof pos.y !== "number") continue;
      const timeOffset = typeof pos.timeOffset === "number" ? pos.timeOffset : 0;
      samples.push({
        offsetMs: Math.max(0, event.timestamp + timeOffset - startTimeMs),
        x: pos.x,
        y: pos.y,
      });
    }
  }
  samples.sort((a, b) => a.offsetMs - b.offsetMs);
  return samples;
}

/**
 * Binary-searches the latest recorded cursor sample index at or before `offsetMs`.
 */
export function findCursorSampleIndex(
  samples: CursorSample[],
  offsetMs: number,
): number {
  if (samples.length === 0 || offsetMs < samples[0].offsetMs) return -1;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (samples[mid].offsetMs <= offsetMs) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Clears the rrweb mouse tail canvas when resetting or seeking before movement.
 */
export function clearMouseTail(container: HTMLElement): void {
  const tail = container.querySelector<HTMLCanvasElement>(".replayer-mouse-tail");
  if (!tail) return;
  const ctx = tail.getContext("2d");
  if (ctx) ctx.clearRect(0, 0, tail.width, tail.height);
}

/**
 * Keeps `.replayer-mouse` synchronized with recorded pointer movements across
 * seeks, restarts, and events whose target node is missing from rrweb's mirror.
 */
export function createCursorSynchronizer(
  container: HTMLElement,
  samples: CursorSample[],
): (offsetMs: number, forceSeek?: boolean) => void {
  let lastIndex = -1;
  let lastLeft = "";
  let lastTop = "";

  return (offsetMs: number, forceSeek = false): void => {
    if (samples.length === 0) return;
    const mouse = container.querySelector<HTMLElement>(".replayer-mouse");
    if (!mouse) return;
    const index = findCursorSampleIndex(samples, offsetMs);
    if (index < 0) {
      mouse.style.left = "";
      mouse.style.top = "";
      mouse.removeAttribute("data-cursor-active");
      clearMouseTail(container);
      lastIndex = -1;
      lastLeft = "";
      lastTop = "";
      return;
    }
    const sample = samples[index];
    const currentLeft = mouse.style.left;
    const currentTop = mouse.style.top;
    const rrwebMoved = currentLeft !== lastLeft || currentTop !== lastTop;
    if (forceSeek || (index !== lastIndex && !rrwebMoved) || (!currentLeft && !currentTop)) {
      mouse.style.left = `${sample.x}px`;
      mouse.style.top = `${sample.y}px`;
    }
    mouse.setAttribute("data-cursor-active", "true");
    lastIndex = index;
    lastLeft = mouse.style.left;
    lastTop = mouse.style.top;
  };
}
