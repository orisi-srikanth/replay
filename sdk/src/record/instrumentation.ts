import type { eventWithTime } from "rrweb";
import { buildCssSelector, startClickTracking } from "./click-tracking";
import { resolveConfigEndpoint } from "../boot/config";
import { startDeadClickDetection } from "./dead-click-detection";
import { createEngagementTracker, type EngagementTracker } from "../session/engagement-tracking";
import { startErrorTracking } from "./error-tracking";
import {
  createQuickBackDetector,
  startExcessiveScrollDetection,
  type QuickBackDetector,
} from "./frustration-detection";
import { startNetworkMonitoring } from "./network-monitoring";
import {
  createEventSanitizer,
  extractSafeUtmParams,
  safePageUrl,
  sanitizeDocumentTitle,
} from "../masking/privacy";
import { startRageClickDetection } from "./rage-click-detection";
import { startRecording } from "./recording";
import { createScrollTracker } from "./scroll-tracking";
import type { NavigationSource, ReplaySession } from "../session/session";
import { resolveIngestionEndpoint, type EventTransport } from "../transport/transport";
import type { ReplaySdkOptions } from "../types";
import { getViewportSnapshot, startViewportTracking } from "./viewport-tracking";
import { createWebVitalsTracker, type WebVitalsTracker } from "./web-vitals";

export interface InstrumentationHandles {
  stop(): void;
  resetScrollDepth(): void;
  resetExcessiveScroll(): void;
  onNavigate(url: string, pageSeq: number, navType: NavigationSource): void;
}

export function buildPageViewPayload(
  session: ReplaySession,
  url: string,
  navigationType: NavigationSource,
  referrerUrl?: string,
): Record<string, unknown> {
  const viewport = getViewportSnapshot();
  const payload: Record<string, unknown> = {
    page_url: safePageUrl(url),
    page_seq: session.nextPageSeq(),
    viewport_width: viewport.width,
    viewport_height: viewport.height,
    navigation_type: navigationType,
  };
  const title = sanitizeDocumentTitle(document.title ?? "");
  if (title) payload.title = title;
  if (referrerUrl) {
    const safeReferrer = safePageUrl(referrerUrl);
    if (safeReferrer !== "[blocked-url]") payload.referrer = safeReferrer;
  }
  const utm = extractSafeUtmParams(url);
  if (utm) payload.utm = utm;
  return payload;
}

export function startInstrumentation(params: {
  options: ReplaySdkOptions;
  session: ReplaySession;
  transport: EventTransport;
  apiBaseUrl: string;
  projectKey: string;
  blockedSelectors: string[];
  initialNavType: NavigationSource;
  initialReferrer?: string;
  enforceSessionDuration: () => boolean;
  onRecordingFailure: (error: Error, errorCode: string) => void;
  onStarted: () => void;
  emitPageView: (url: string, navType: NavigationSource, referrerUrl?: string) => number;
}): InstrumentationHandles | null {
  const {
    options,
    session,
    transport,
    apiBaseUrl,
    projectKey,
    blockedSelectors,
    initialNavType,
    initialReferrer,
    enforceSessionDuration,
    onRecordingFailure,
    onStarted,
    emitPageView,
  } = params;

  const USER_INTERACTION_EVENTS = new Set([
    "click",
    "rage_click",
    "dead_click",
    "error_click",
    "scroll",
    "scroll_depth",
    "excessive_scroll",
    "quick_back",
    "page_view",
  ]);
  // rrweb IncrementalSource values triggered by actual user input (excludes
  // background DOM mutations, stylesheet updates, fonts, adopted sheets, etc.).
  const RRWEB_USER_INTERACTION_SOURCES = new Set([
    1, // MouseMove
    2, // MouseInteraction
    3, // Scroll
    4, // ViewportResize
    5, // Input
    6, // TouchMove
    7, // MediaInteraction
    9, // Drag
    10, // Selection
  ]);
  const isRrwebUserInteraction = (event: eventWithTime): boolean => {
    if (event.type !== 3 || typeof event.data !== "object" || event.data === null) {
      return false;
    }
    const source = (event.data as { source?: unknown }).source;
    return typeof source === "number" && RRWEB_USER_INTERACTION_SOURCES.has(source);
  };

  const cleanup: Array<() => void> = [];
  const emit = (eventType: string, data: Record<string, unknown>, timestamp?: number): void => {
    if (enforceSessionDuration()) return;
    if (USER_INTERACTION_EVENTS.has(eventType)) {
      session.touch();
    }
    transport.enqueue(eventType, data, timestamp);
  };
  const sanitizeEvent = createEventSanitizer();
  let rrwebMutationVersion = 0;
  let networkActivityVersion = 0;
  let lastClick: {
    selector: string;
    target_tag: string;
    x: number;
    y: number;
    timestamp: number;
  } | null = null;

  try {
    cleanup.push(startRecording(
      (event: eventWithTime, meta) => {
        if (enforceSessionDuration()) return;
        if (
          event.type === 3 &&
          typeof event.data === "object" &&
          event.data !== null &&
          (event.data as { source?: number }).source === 0
        ) {
          rrwebMutationVersion += 1;
        }
        if (!meta?.isScheduledSnapshot && isRrwebUserInteraction(event)) {
          session.touch();
        }
        transport.enqueue(`rrweb:${String(event.type)}`, {
          event: sanitizeEvent(event),
          page_url: safePageUrl(window.location.href),
        }, event.timestamp);
      },
      {
        blockedSelectors,
        maskSelectors: options.maskSelectors,
        maskAllInputs: options.maskAllInputs,
        maskingMode: options.maskingMode,
        phi: options.phi,
      },
      (error) => onRecordingFailure(error, "rrweb_runtime_error"),
    ));
  } catch (error) {
    onRecordingFailure(
      error instanceof Error ? error : new Error("rrweb initialization failed."),
      "rrweb_initialization_error",
    );
    return null;
  }

  const clicks = startClickTracking(emit, blockedSelectors);
  cleanup.push(clicks.subscribe((click) => {
    lastClick = {
      selector: buildCssSelector(click.element),
      target_tag: click.element.tagName.toLowerCase(),
      x: click.x,
      y: click.y,
      timestamp: click.timestamp,
    };
  }));
  cleanup.push(() => clicks.stop());
  cleanup.push(startDeadClickDetection(
    clicks,
    emit,
    options,
    () => rrwebMutationVersion,
    () => networkActivityVersion,
  ));
  cleanup.push(startRageClickDetection(clicks, emit, options));
  // Mouse movement is captured by rrweb at mousemoveWait: 50 to avoid duplicate events.
  const scroll = createScrollTracker(emit);
  cleanup.push(scroll.stop);
  const excessiveScroll = startExcessiveScrollDetection(scroll, emit, options, () => session.getPageSeq());
  cleanup.push(excessiveScroll.stop);
  const ERROR_CLICK_WINDOW_MS = 1_000;
  const emitWithErrorClick = (
    eventType: string,
    data: Record<string, unknown>,
    timestamp?: number,
  ): void => {
    emit(eventType, data, timestamp);
    if (
      (eventType === "javascript_error" || eventType === "unhandled_rejection") &&
      lastClick !== null
    ) {
      const errorTs = timestamp ?? Date.now();
      const deltaMs = errorTs - lastClick.timestamp;
      if (deltaMs >= 0 && deltaMs <= ERROR_CLICK_WINDOW_MS) {
        emit(
          "error_click",
          {
            selector: lastClick.selector,
            target_tag: lastClick.target_tag,
            x: lastClick.x,
            y: lastClick.y,
            ms_since_click: Math.round(deltaMs),
            error_event_type: eventType,
            error_name: typeof data.name === "string" ? data.name : "Error",
            error_message: typeof data.message === "string" ? data.message : "",
          },
          errorTs,
        );
        lastClick = null;
      }
    }
  };
  cleanup.push(startErrorTracking(emitWithErrorClick));
  cleanup.push(startViewportTracking(emit));
  if (options.networkMonitoring === true) {
    cleanup.push(startNetworkMonitoring(
      (eventType, data, timestamp) => {
        networkActivityVersion += 1;
        emit(eventType, data, timestamp);
      },
      {
        ignoreUrls: [resolveIngestionEndpoint(apiBaseUrl), resolveConfigEndpoint(apiBaseUrl, projectKey)],
      },
    ));
  }

  transport.enqueue("recording_started", {});
  onStarted();
  const initialPageSeq = emitPageView(
    window.location.href,
    initialNavType,
    initialReferrer ?? (document.referrer || undefined),
  );
  let webVitalsTracker: WebVitalsTracker | null = null;
  if (options.webVitals === true) {
    webVitalsTracker = createWebVitalsTracker(emit, { pageUrl: window.location.href, pageSeq: initialPageSeq });
    cleanup.push(() => { webVitalsTracker?.stop(); webVitalsTracker = null; });
  }
  let engagementTracker: EngagementTracker | null = createEngagementTracker(emit, initialPageSeq);
  cleanup.push(() => { engagementTracker?.stop(); engagementTracker = null; });
  let quickBackDetector: QuickBackDetector | null = createQuickBackDetector(emit, window.location.href, initialPageSeq, options);
  cleanup.push(() => { quickBackDetector?.stop(); quickBackDetector = null; });

  return {
    stop: () => cleanup.reverse().forEach((stop) => stop()),
    resetScrollDepth: scroll.reset,
    resetExcessiveScroll: excessiveScroll.reset,
    onNavigate: (url, pageSeq, navType) => {
      webVitalsTracker?.onNavigate({ pageUrl: url, pageSeq });
      engagementTracker?.onNavigate(pageSeq);
      quickBackDetector?.recordNavigation(url, pageSeq, navType);
    },
  };
}
