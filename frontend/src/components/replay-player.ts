import { Replayer, type eventWithTime } from "rrweb";
import type { RecordedEvent, SessionDetail } from "../types";
import { root, setMessage } from "../utils/dom";
import {
  escapeHtml,
  formatDuration,
  isObjectRecord,
  safeRecordedPageUrl,
} from "../utils/format";
import {
  applyIframeDocumentHardening,
  sanitizePlaybackEvents,
  verifyAndHardenReplayIframe,
} from "../utils/replay-security";
import {
  createCursorSynchronizer,
  extractCursorTimeline,
} from "../utils/replay-cursor";
import { icon } from "./icons";

const CLICK_WAVE_TYPES = new Set([2, 4, 7]);
const RRWEB_TYPE_ORDER: Record<number, number> = {
  4: 0,
  2: 1,
  0: 2,
  1: 3,
  3: 4,
  5: 5,
  6: 6,
};
let activeReplayer: Replayer | null = null;
let replayFrame: number | null = null;
let activeStageObserver: ResizeObserver | null = null;
let activeStageResizeHandler: (() => void) | null = null;

function spawnClickWave(container: HTMLElement, x?: number, y?: number): void {
  const wrapper = container.querySelector<HTMLElement>(".replayer-wrapper") ?? container;
  const mouse = wrapper.querySelector<HTMLElement>(".replayer-mouse");
  const left = typeof x === "number" ? `${x}px` : mouse?.style.left ?? "";
  const top = typeof y === "number" ? `${y}px` : mouse?.style.top ?? "";
  if (!left || !top) return;
  const wave = document.createElement("span");
  wave.className = "replay-click-wave";
  wave.style.left = left;
  wave.style.top = top;
  wave.setAttribute("aria-hidden", "true");
  wave.innerHTML = "<span></span><span></span>";
  wrapper.appendChild(wave);
  window.setTimeout(() => wave.remove(), 750);
}

export function stopReplayPlayer(): void {
  if (replayFrame !== null) cancelAnimationFrame(replayFrame);
  replayFrame = null;
  activeStageObserver?.disconnect();
  activeStageObserver = null;
  if (activeStageResizeHandler) {
    window.removeEventListener("resize", activeStageResizeHandler);
    activeStageResizeHandler = null;
  }
  activeReplayer?.destroy();
  activeReplayer = null;
}

function replayEvent(value: RecordedEvent): eventWithTime | null {
  if (
    !value.event_type.startsWith("rrweb:") ||
    !isObjectRecord(value.data) ||
    typeof value.data.type !== "number" ||
    typeof value.data.timestamp !== "number" ||
    !isObjectRecord(value.data.data)
  ) {
    return null;
  }
  return value.data as eventWithTime;
}

interface ReplayActivity {
  event: RecordedEvent;
  offset: number;
  label: string;
  detail: string;
  markerClass: "click-marker" | "scroll-marker" | null;
}

function replayActivities(
  events: RecordedEvent[],
  startTime: number,
): ReplayActivity[] {
  let pageViews = 0;
  const activities: ReplayActivity[] = [];
  events.forEach((event) => {
    let label: string | null = null;
    let detail = "";
    let markerClass: ReplayActivity["markerClass"] = null;
    const data = event.data;
    if (event.event_type === "page_view") {
      label = pageViews === 0 ? "Page view" : "Navigation";
      pageViews += 1;
      detail = typeof data.page_url === "string"
        ? safeRecordedPageUrl(data.page_url)
        : "";
    } else if (event.event_type === "navigation") {
      label = "Navigation";
      detail = typeof data.page_url === "string"
        ? safeRecordedPageUrl(data.page_url)
        : "";
    } else if (event.event_type === "click") {
      label = "Click";
      detail = typeof data.target_tag === "string"
        ? `${data.target_tag.toLowerCase()} interaction`
        : "Recorded pointer interaction";
      markerClass = "click-marker";
    } else if (event.event_type === "scroll") {
      label = "Scroll";
      const depth = typeof data.depth_percent === "number"
        ? `${Math.round(data.depth_percent)}% depth`
        : "Scroll position changed";
      detail = depth;
      markerClass = "scroll-marker";
    } else if (event.event_type === "javascript_error") {
      label = "JavaScript error";
    } else if (event.event_type === "unhandled_rejection") {
      label = "Unhandled rejection";
    } else if (
      event.event_type === "custom" ||
      event.event_type === "custom_event" ||
      event.event_type.startsWith("custom:")
    ) {
      label = "Custom event";
    }
    if (label) {
      activities.push({
        event,
        offset: Math.max(0, new Date(event.timestamp).getTime() - startTime),
        label,
        detail,
        markerClass,
      });
    }
  });
  return activities;
}

export function mountReplayPlayer(session: SessionDetail): void {
  const container = root.querySelector<HTMLElement>("[data-replay-root]");
  const seek = root.querySelector<HTMLInputElement>("[data-replay-seek]");
  const toggle = root.querySelector<HTMLButtonElement>("[data-replay-toggle]");
  const restart = root.querySelector<HTMLButtonElement>("[data-replay-restart]");
  const speed = root.querySelector<HTMLSelectElement>("[data-replay-speed]");
  const progress = root.querySelector<HTMLElement>("[data-replay-progress]");
  const markers = root.querySelector<HTMLElement>("[data-timeline-markers]");
  const timeLabel = root.querySelector<HTMLElement>("[data-replay-time]");
  const scrollThumb = root.querySelector<HTMLElement>("[data-scroll-thumb]");
  const scrollDepth = root.querySelector<HTMLElement>("[data-scroll-depth]");
  const activityList = root.querySelector<HTMLOListElement>("[data-replay-activity-list]");
  const currentPageUrl = root.querySelector<HTMLElement>("[data-current-page-url]");
  const message = root.querySelector<HTMLElement>(".replay-message");
  if (
    !container ||
    !seek ||
    !toggle ||
    !restart ||
    !speed ||
    !progress ||
    !markers ||
    !timeLabel ||
    !activityList
  ) return;

  const events = session.events
    .map((event, index) => ({ event, index, rrweb: replayEvent(event) }))
    .filter((entry): entry is { event: RecordedEvent; index: number; rrweb: eventWithTime } => entry.rrweb !== null)
    .sort((a, b) => {
      if (a.rrweb.timestamp !== b.rrweb.timestamp) {
        return a.rrweb.timestamp - b.rrweb.timestamp;
      }
      const orderDiff = (RRWEB_TYPE_ORDER[a.rrweb.type] ?? 99) - (RRWEB_TYPE_ORDER[b.rrweb.type] ?? 99);
      return orderDiff !== 0 ? orderDiff : a.index - b.index;
    });
  const rrwebStart = events[0]?.rrweb.timestamp ?? new Date(session.started_at).getTime();
  const activityEvents = replayActivities(session.events, rrwebStart);
  const renderActivityList = (playerAvailable: boolean): void => {
    activityList.innerHTML = activityEvents.length
      ? activityEvents.map((activity, index) => {
        const time = formatDuration(activity.offset / 1000);
        const detail = activity.detail
          ? `<small>${escapeHtml(activity.detail)}</small>`
          : "";
        return `<li><button type="button" class="replay-activity-item" data-activity-index="${index}" data-activity-offset="${activity.offset}" ${playerAvailable ? "" : "disabled"}><time>${time}</time><span><b>${escapeHtml(activity.label)}</b>${detail}</span></button></li>`;
      }).join("")
      : `<li class="analytics-empty">No activity events were recorded.</li>`;
  };
  if (!events.some(({ rrweb }) => rrweb.type === 2)) {
    container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>This session has no rrweb snapshot events to play.</p></div>`;
    renderActivityList(false);
    setMessage(message, "Replay data is not available for this session.", "error");
    return;
  }

  try {
    container.replaceChildren();
    const fitStage = (): void => {
      const wrapper = container.querySelector<HTMLElement>(".replayer-wrapper");
      const iframe = wrapper?.querySelector<HTMLIFrameElement>("iframe");
      if (!wrapper || !iframe) return;
      const recordedWidth = Number(iframe.getAttribute("width")) || iframe.clientWidth;
      const recordedHeight = Number(iframe.getAttribute("height")) || iframe.clientHeight;
      const availableWidth = container.clientWidth;
      const availableHeight = container.clientHeight;
      if (
        recordedWidth > 0 &&
        recordedHeight > 0 &&
        availableWidth > 0 &&
        availableHeight > 0
      ) {
        const scale = Math.min(
          availableWidth / recordedWidth,
          availableHeight / recordedHeight,
        );
        wrapper.style.width = `${recordedWidth}px`;
        wrapper.style.height = `${recordedHeight}px`;
        wrapper.style.transform = `translate(-50%, -50%) scale(${scale})`;
        wrapper.style.setProperty("--replay-stage-scale", String(scale));
      }
    };
    const sanitizedEvents = sanitizePlaybackEvents(events.map(({ rrweb }) => rrweb));
    const cursorTimeline = extractCursorTimeline(sanitizedEvents, rrwebStart);
    const syncCursor = createCursorSynchronizer(container, cursorTimeline);
    const player = new Replayer(sanitizedEvents, {
      root: container,
      mouseTail: true,
      showWarning: false,
      UNSAFE_replayCanvas: false,
    });
    if (!verifyAndHardenReplayIframe(container)) {
      player.destroy();
      container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>Replay iframe failed security sandbox verification.</p></div>`;
      setMessage(message, "Replay playback blocked due to missing iframe isolation.", "error");
      return;
    }
    applyIframeDocumentHardening(container);
    activeReplayer = player;
    fitStage();
    if (typeof ResizeObserver !== "undefined") {
      activeStageObserver = new ResizeObserver(fitStage);
      activeStageObserver.observe(container);
    } else {
      activeStageResizeHandler = fitStage;
      window.addEventListener("resize", fitStage);
    }
    renderActivityList(true);
    const duration = Math.max(
      player.getMetaData().totalTime,
      session.duration_seconds * 1000,
    );
    seek.max = String(duration);
    seek.disabled = false;
    toggle.disabled = false;
    restart.disabled = false;
    speed.disabled = false;
    player.pause(0);

    markers.innerHTML = activityEvents
      .filter((activity) => activity.markerClass !== null)
      .map((activity) => {
      const { offset, markerClass, label } = activity;
      const position = duration ? Math.min(100, offset / duration * 100) : 0;
      return `<span class="timeline-marker ${markerClass}" style="left:${position}%" title="${escapeHtml(label)} activity"></span>`;
    }).join("");

    const updatePlayback = (forceCursorSync = false): void => {
      replayFrame = null;
      const current = Math.max(0, Math.min(duration, player.getCurrentTime()));
      seek.value = String(current);
      progress.style.width = `${duration ? current / duration * 100 : 0}%`;
      timeLabel.textContent = `${formatDuration(current / 1000)} / ${formatDuration(duration / 1000)}`;
      toggle.textContent = player.isPlaying() ? "Pause" : "Play";
      syncCursor(current, forceCursorSync);
      const activeScroll = [...activityEvents]
        .reverse()
        .find(({ event, offset }) => event.event_type === "scroll" && offset <= current);
      if (activeScroll && scrollThumb && scrollDepth) {
        const data = activeScroll.event.data;
        const y = typeof data.y === "number" ? data.y : 0;
        const documentHeight = typeof data.document_height === "number" ? data.document_height : 0;
        const viewportHeight = typeof data.viewport_height === "number" ? data.viewport_height : 0;
        const position = documentHeight > viewportHeight
          ? Math.max(0, Math.min(100, y / (documentHeight - viewportHeight) * 100))
          : 0;
        const depth = typeof data.depth_percent === "number" ? Math.round(data.depth_percent) : 0;
        scrollThumb.style.top = `${position}%`;
        scrollDepth.textContent = `${depth}% depth`;
      } else if (scrollThumb && scrollDepth) {
        scrollThumb.style.top = "0%";
        scrollDepth.textContent = "0% depth";
      }
      const activePage = [...activityEvents]
        .reverse()
        .find(({ event, offset }) => event.event_type === "page_view" && offset <= current);
      if (activePage && currentPageUrl) {
        const pageUrl = activePage.event.data.page_url;
        if (typeof pageUrl === "string") {
          currentPageUrl.textContent = safeRecordedPageUrl(pageUrl);
        }
      }
      let activeActivityIndex = -1;
      activityEvents.forEach((activity, index) => {
        if (activity.offset <= current) activeActivityIndex = index;
      });
      activityList.querySelectorAll<HTMLButtonElement>("[data-activity-index]").forEach((button) => {
        const isCurrent = Number(button.dataset.activityIndex) === activeActivityIndex;
        button.classList.toggle("active", isCurrent);
        if (isCurrent) button.setAttribute("aria-current", "time");
        else button.removeAttribute("aria-current");
      });
      if (player.isPlaying()) {
        replayFrame = requestAnimationFrame(() => updatePlayback(false));
      }
    };

    toggle.addEventListener("click", () => {
      if (player.isPlaying()) player.pause();
      else player.play(player.getCurrentTime());
      updatePlayback(false);
    });
    restart.addEventListener("click", () => {
      player.pause(0);
      syncCursor(0, true);
      player.play(0);
      updatePlayback(true);
    });
    seek.addEventListener("input", () => {
      const targetOffset = Number(seek.value);
      const resume = player.isPlaying();
      player.pause(targetOffset);
      if (resume) player.play(targetOffset);
      updatePlayback(true);
    });
    speed.addEventListener("change", () => player.setConfig({ speed: Number(speed.value) }));
    activityList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>("[data-activity-offset]");
      if (!button || button.disabled) return;
      player.pause(Number(button.dataset.activityOffset));
      const activityIndex = Number(button.dataset.activityIndex);
      const selected = Number.isInteger(activityIndex) ? activityEvents[activityIndex] : undefined;
      if (
        selected?.event.event_type === "click" &&
        typeof selected.event.data.x === "number" &&
        typeof selected.event.data.y === "number"
      ) {
        spawnClickWave(container, selected.event.data.x, selected.event.data.y);
      }
      updatePlayback(true);
    });
    player.on("mouse-interaction", (payload: unknown) => {
      const interactionType = isObjectRecord(payload) ? payload.type : undefined;
      if (typeof interactionType !== "number" || !CLICK_WAVE_TYPES.has(interactionType)) return;
      queueMicrotask(() => {
        if (activeReplayer === player) spawnClickWave(container);
      });
    });
    player.on("fullsnapshot-rebuilded", () => {
      applyIframeDocumentHardening(container);
      fitStage();
    });
    player.on("resize", fitStage);
    player.on("finish", () => updatePlayback(false));
    player.on("pause", () => updatePlayback(false));
    player.on("start", () => updatePlayback(false));
    updatePlayback(true);
  } catch {
    container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>Unable to initialize the recorded replay.</p></div>`;
    setMessage(message, "The saved replay events could not be played.", "error");
  }
}
