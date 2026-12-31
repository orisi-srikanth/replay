export type ViewportOrientation = "portrait" | "landscape";

export interface ViewportSnapshot {
  width: number;
  height: number;
  device_pixel_ratio: number;
  orientation: ViewportOrientation;
  orientation_angle: number | null;
}

export interface ViewportTrackingOptions {
  throttleMs?: number;
  emitInitial?: boolean;
}

const DEFAULT_THROTTLE_MS = 150;

function readOrientation(width: number, height: number): {
  orientation: ViewportOrientation;
  orientation_angle: number | null;
} {
  try {
    const screenOrientation =
      typeof window !== "undefined" ? window.screen?.orientation : undefined;
    if (screenOrientation && typeof screenOrientation.type === "string") {
      const type = screenOrientation.type.toLowerCase();
      const angle =
        typeof screenOrientation.angle === "number" &&
        Number.isFinite(screenOrientation.angle)
          ? screenOrientation.angle
          : null;
      if (type.startsWith("portrait")) {
        return { orientation: "portrait", orientation_angle: angle };
      }
      if (type.startsWith("landscape")) {
        return { orientation: "landscape", orientation_angle: angle };
      }
    }
  } catch {
    // Fall back to viewport dimensions if Screen Orientation API is inaccessible.
  }
  return {
    orientation: height >= width ? "portrait" : "landscape",
    orientation_angle: null,
  };
}

export function getViewportSnapshot(): ViewportSnapshot {
  const rawWidth = typeof window !== "undefined" ? window.innerWidth : 0;
  const rawHeight = typeof window !== "undefined" ? window.innerHeight : 0;
  const width = Number.isFinite(rawWidth) ? Math.max(0, Math.round(rawWidth)) : 0;
  const height = Number.isFinite(rawHeight) ? Math.max(0, Math.round(rawHeight)) : 0;
  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  const devicePixelRatio =
    typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0
      ? Math.round(rawDpr * 100) / 100
      : 1;
  const { orientation, orientation_angle } = readOrientation(width, height);
  return {
    width,
    height,
    device_pixel_ratio: devicePixelRatio,
    orientation,
    orientation_angle,
  };
}

export function startViewportTracking(
  emit: (eventType: string, data: Record<string, unknown>, timestamp?: number) => void,
  options: ViewportTrackingOptions = {},
): () => void {
  const throttleMs =
    typeof options.throttleMs === "number" &&
    Number.isFinite(options.throttleMs) &&
    options.throttleMs >= 0
      ? options.throttleMs
      : DEFAULT_THROTTLE_MS;
  const emitInitial = options.emitInitial ?? true;

  let stopped = false;
  let timer: number | undefined;
  let last = getViewportSnapshot();

  if (emitInitial) {
    emit("viewport_resize", {
      ...last,
      orientation_changed: false,
      initial: true,
    });
  }

  const flushChange = (): void => {
    timer = undefined;
    if (stopped) return;
    const current = getViewportSnapshot();
    const dimensionsChanged =
      current.width !== last.width || current.height !== last.height;
    const dprChanged = current.device_pixel_ratio !== last.device_pixel_ratio;
    const orientationChanged = current.orientation !== last.orientation;
    if (!dimensionsChanged && !dprChanged && !orientationChanged) return;
    last = current;
    emit("viewport_resize", {
      ...current,
      orientation_changed: orientationChanged,
    });
  };

  const scheduleCheck = (): void => {
    if (stopped || timer !== undefined) return;
    timer = window.setTimeout(flushChange, throttleMs);
  };

  window.addEventListener("resize", scheduleCheck, { passive: true });
  window.addEventListener("orientationchange", scheduleCheck, { passive: true });

  let screenOrientation: ScreenOrientation | null = null;
  try {
    const candidate = window.screen?.orientation;
    if (candidate && typeof candidate.addEventListener === "function") {
      candidate.addEventListener("change", scheduleCheck);
      screenOrientation = candidate;
    }
  } catch {
    screenOrientation = null;
  }

  return () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    window.removeEventListener("resize", scheduleCheck);
    window.removeEventListener("orientationchange", scheduleCheck);
    if (screenOrientation && typeof screenOrientation.removeEventListener === "function") {
      try {
        screenOrientation.removeEventListener("change", scheduleCheck);
      } catch {
        // Ignore teardown errors on restricted Screen Orientation objects.
      }
    }
  };
}
