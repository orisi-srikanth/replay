import { Replayer, type eventWithTime } from "rrweb";
import type { RecordedEvent, SessionDetail } from "../types";
import { root, setMessage } from "../utils/dom";
import {
  escapeHtml,
  formatDuration,
  isObjectRecord,
  safeRecordedPageUrl,
} from "../utils/format";
import { icon } from "./icons";

let activeReplayer: Replayer | null = null;
let replayFrame: number | null = null;

export function stopReplayPlayer(): void {
  if (replayFrame !== null) cancelAnimationFrame(replayFrame);
  replayFrame = null;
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
    .map((event) => ({ event, rrweb: replayEvent(event) }))
    .filter((entry): entry is { event: RecordedEvent; rrweb: eventWithTime } => entry.rrweb !== null);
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
    const player = new Replayer(events.map(({ rrweb }) => rrweb), {
      root: container,
      mouseTail: true,
      showWarning: false,
    });
    activeReplayer = player;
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

    const updatePlayback = (): void => {
      const current = Math.max(0, Math.min(duration, player.getCurrentTime()));
      seek.value = String(current);
      progress.style.width = `${duration ? current / duration * 100 : 0}%`;
      timeLabel.textContent = `${formatDuration(current / 1000)} / ${formatDuration(duration / 1000)}`;
      toggle.textContent = player.isPlaying() ? "Pause" : "Play";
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
      if (player.isPlaying() && replayFrame === null) {
        replayFrame = requestAnimationFrame(updatePlayback);
      }
      else replayFrame = null;
    };

    toggle.addEventListener("click", () => {
      if (player.isPlaying()) player.pause();
      else player.play(Number(seek.value));
      updatePlayback();
    });
    restart.addEventListener("click", () => {
      player.pause(0);
      player.play(0);
      updatePlayback();
    });
    seek.addEventListener("input", () => {
      const resume = player.isPlaying();
      player.pause(Number(seek.value));
      if (resume) player.play(Number(seek.value));
      updatePlayback();
    });
    speed.addEventListener("change", () => player.setConfig({ speed: Number(speed.value) }));
    activityList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>("[data-activity-offset]");
      if (!button || button.disabled) return;
      player.pause(Number(button.dataset.activityOffset));
      updatePlayback();
    });
    player.on("finish", updatePlayback);
    player.on("pause", updatePlayback);
    player.on("play", updatePlayback);
    updatePlayback();
  } catch {
    container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>Unable to initialize the recorded replay.</p></div>`;
    setMessage(message, "The saved replay events could not be played.", "error");
  }
}
