"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Replayer, type eventWithTime } from "rrweb";
import "rrweb/dist/style.css";
import { replayApi } from "@/lib/api";
import { formatSelectorLabel } from "@/lib/format";

export interface HeatmapPoint {
  selector: string;
  bx: number;
  by: number;
  clicks: number;
}

interface HeatmapCanvasProps {
  points: HeatmapPoint[];
  snapshotRef?: { session_id: string; date: string } | null;
  urlPath: string;
  device: string;
}

interface RawEventChunk {
  event_id: string;
  event_type: string;
  chunk_index: number;
  total_chunks: number;
  payload_chunk: string;
}

function isValidRrwebEvent(value: unknown): value is eventWithTime {
  if (typeof value !== "object" || value === null) return false;
  const ev = value as { type?: unknown; timestamp?: unknown };
  return typeof ev.type === "number" && typeof ev.timestamp === "number" && Number.isFinite(ev.timestamp);
}

function unwrapRrwebEvent(raw: unknown): eventWithTime | null {
  if (typeof raw !== "object" || raw === null) return null;
  if (isValidRrwebEvent(raw)) return raw;

  const wrapper = raw as {
    event_type?: unknown;
    timestamp?: unknown;
    data?: { event?: unknown } | unknown;
  };
  if (
    typeof wrapper.event_type === "string" &&
    wrapper.event_type.startsWith("rrweb:") &&
    wrapper.data &&
    typeof wrapper.data === "object"
  ) {
    const inner = (wrapper.data as { event?: unknown }).event;
    if (isValidRrwebEvent(inner)) return inner;
    if (typeof inner === "object" && inner !== null && typeof (inner as { type?: unknown }).type === "number") {
      const ts = typeof wrapper.timestamp === "string" ? Date.parse(wrapper.timestamp) : NaN;
      if (Number.isFinite(ts)) {
        return { ...(inner as Record<string, unknown>), timestamp: ts } as eventWithTime;
      }
    }
  }
  return null;
}

async function decodeChunkBytes(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip && typeof DecompressionStream !== "undefined") {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }
  return new TextDecoder("utf-8").decode(bytes);
}

async function fetchAndParseChunk(url: string): Promise<{ events: eventWithTime[]; chunks: RawEventChunk[] }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chunk fetch failed (${res.status})`);
  const text = await decodeChunkBytes(await res.arrayBuffer());
  const events: eventWithTime[] = [];
  const chunks: RawEventChunk[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as { events?: unknown[]; event_chunks?: RawEventChunk[] };
      if (Array.isArray(parsed.events)) {
        for (const item of parsed.events) {
          const ev = unwrapRrwebEvent(item);
          if (ev) events.push(ev);
        }
      } else {
        const ev = unwrapRrwebEvent(parsed);
        if (ev) events.push(ev);
      }
      if (Array.isArray(parsed.event_chunks)) {
        for (const c of parsed.event_chunks) {
          if (c && typeof c.event_id === "string" && typeof c.payload_chunk === "string") {
            chunks.push(c);
          }
        }
      }
    } catch {
      // skip malformed line
    }
  }
  return { events, chunks };
}

function reassembleEventChunks(allChunks: RawEventChunk[]): eventWithTime[] {
  const grouped = new Map<string, RawEventChunk[]>();
  for (const c of allChunks) {
    if (!c.event_type.startsWith("rrweb:")) continue;
    const list = grouped.get(c.event_id);
    if (list) list.push(c);
    else grouped.set(c.event_id, [c]);
  }
  const out: eventWithTime[] = [];
  for (const list of grouped.values()) {
    list.sort((a, b) => a.chunk_index - b.chunk_index);
    const total = list[0]?.total_chunks ?? list.length;
    if (list.length < total) continue;
    try {
      const data = JSON.parse(list.map((c) => c.payload_chunk).join("")) as { event?: unknown };
      const ev = unwrapRrwebEvent(data.event ?? data);
      if (ev) out.push(ev);
    } catch {
      // skip corrupted chunk group
    }
  }
  return out;
}

function sanitizeRrwebEvents(events: eventWithTime[]): eventWithTime[] {
  const out: eventWithTime[] = [];
  let seenFirstSnapshot = false;
  let lastSnapshotTs = -1;

  for (const ev of events) {
    if (ev.type === 2 && ev.data && typeof ev.data === "object") {
      if (ev.timestamp === lastSnapshotTs) continue;
      lastSnapshotTs = ev.timestamp;
      const data = ev.data as { node?: Record<string, unknown> };
      const node = data.node;
      if (node && node.type === 0 && Array.isArray(node.childNodes)) {
        const children = node.childNodes as Array<Record<string, unknown>>;
        const doctypes = children.filter((c) => c?.type === 1);
        const others = children.filter((c) => c?.type !== 1);
        const nextChildren = !seenFirstSnapshot && doctypes.length > 0 ? [doctypes[0], ...others] : others;
        seenFirstSnapshot = true;
        out.push({
          ...ev,
          data: { ...data, node: { ...node, compatMode: "CSS1Compat", childNodes: nextChildren } },
        } as eventWithTime);
        continue;
      }
      seenFirstSnapshot = true;
    }
    out.push(ev);
  }
  return out;
}

function getRecordedViewport(events: eventWithTime[], fallbackW: number, fallbackH: number): { width: number; height: number } {
  for (const ev of events) {
    if (ev.type === 4) {
      const d = ev.data as { width?: number; height?: number } | undefined;
      if (d && Number(d.width) > 0 && Number(d.height) > 0) {
        return { width: Number(d.width), height: Number(d.height) };
      }
    }
  }
  return { width: fallbackW, height: fallbackH };
}

/**
 * Find the first timestamp offset (ms from events[0]) where a SPA page has
 * actually mounted DOM + styles. Frame 0 in Vite/React apps is often an empty
 * `<div id="root"></div>`, while the real UI arrives ~150-500ms later via
 * `type === 3` DOM mutation events.
 */
function findBestInitialFrameOffset(events: eventWithTime[]): number {
  if (events.length === 0) return 0;
  const t0 = events[0].timestamp;
  const firstSnap = events.find((e) => e.type === 2);
  if (!firstSnap) return 0;

  // Check if the initial full snapshot already contains meaningful UI elements
  const snapJson = JSON.stringify((firstSnap.data as { node?: unknown } | undefined)?.node ?? {});
  const snapHasUi =
    snapJson.length > 2500 ||
    /"tagName":"(button|form|input|nav|aside|table|h1|h2|a|img)"/i.test(snapJson);

  if (snapHasUi) {
    return Math.max(0, firstSnap.timestamp - t0 + 150);
  }

  // Otherwise wait for the first substantial DOM mutation burst (styles / root mount)
  const firstBigMutation = events.find(
    (e) =>
      e.type === 3 &&
      e.timestamp >= firstSnap.timestamp &&
      JSON.stringify(e.data ?? "").length > 1500,
  );
  if (firstBigMutation) {
    // Advance slightly past the initial burst so follow-up render mutations settle
    return Math.max(0, firstBigMutation.timestamp - t0 + 450);
  }

  return Math.max(0, firstSnap.timestamp - t0 + 500);
}

/** Build a 256-entry thermal RGBA color lookup table (transparent -> blue -> cyan -> green -> yellow -> red). */
function createThermalPalette(): Uint8ClampedArray {
  const paletteCanvas = document.createElement("canvas");
  paletteCanvas.width = 256;
  paletteCanvas.height = 1;
  const ctx = paletteCanvas.getContext("2d");
  if (!ctx) return new Uint8ClampedArray(256 * 4);

  const grad = ctx.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0.0, "rgba(0, 0, 255, 0)");
  grad.addColorStop(0.2, "#3b82f6"); // blue
  grad.addColorStop(0.42, "#06b6d4"); // cyan
  grad.addColorStop(0.62, "#22c55e"); // green
  grad.addColorStop(0.8, "#facc15"); // yellow
  grad.addColorStop(0.92, "#f97316"); // orange
  grad.addColorStop(1.0, "#ef4444"); // red
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

function drawThermalHeatmap(
  canvas: HTMLCanvasElement,
  points: HeatmapPoint[],
  width: number,
  height: number,
  radius: number,
  opacity: number,
  showDots: boolean,
): void {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  if (points.length === 0) return;

  const shadow = document.createElement("canvas");
  shadow.width = width;
  shadow.height = height;
  const sctx = shadow.getContext("2d");
  if (!sctx) return;

  const maxClicks = Math.max(1, ...points.map((p) => p.clicks));

  // Step 1: accumulate soft radial alpha blobs on offscreen grayscale canvas
  for (const pt of points) {
    const cx = pt.bx + 10;
    const cy = pt.by + 10;
    if (cx < -radius || cy < -radius || cx > width + radius || cy > height + radius) continue;

    const normalized = Math.min(1, pt.clicks / maxClicks);
    // Lift single-click spots so sparse pages still glow clearly blue->cyan->yellow
    const alpha = Math.min(1, 0.34 + 0.66 * Math.pow(normalized, 0.7));
    const r = radius * (0.85 + 0.35 * normalized);

    const g = sctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0.0, `rgba(0,0,0,${alpha})`);
    g.addColorStop(0.35, `rgba(0,0,0,${alpha * 0.65})`);
    g.addColorStop(0.7, `rgba(0,0,0,${alpha * 0.22})`);
    g.addColorStop(1.0, "rgba(0,0,0,0)");
    sctx.fillStyle = g;
    sctx.beginPath();
    sctx.arc(cx, cy, r, 0, Math.PI * 2);
    sctx.fill();
  }

  // Step 2: map accumulated alpha through the thermal color palette LUT
  const img = sctx.getImageData(0, 0, width, height);
  const data = img.data;
  const palette = createThermalPalette();
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i];
    if (a === 0) continue;
    const pIdx = a * 4;
    data[i - 3] = palette[pIdx];
    data[i - 2] = palette[pIdx + 1];
    data[i - 1] = palette[pIdx + 2];
    // Smooth opacity ramp so low-intensity fringes stay crisp and readable over page text
    data[i] = Math.round(Math.min(255, a * 1.15) * opacity);
  }
  ctx.putImageData(img, 0, 0);

  // Step 3: optional pinpoint dots for exact click centers
  if (showDots) {
    for (const pt of points) {
      const cx = pt.bx + 10;
      const cy = pt.by + 10;
      ctx.beginPath();
      ctx.arc(cx, cy, pt.clicks > 1 ? 5.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(15,23,42,0.85)";
      ctx.stroke();
    }
  }
}

export function HeatmapCanvas({ points, snapshotRef, urlPath, device }: HeatmapCanvasProps) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const snapshotHostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const replayerRef = useRef<Replayer | null>(null);

  const [radius, setRadius] = useState(52);
  const [opacity, setOpacity] = useState(0.72);
  const [showDots, setShowDots] = useState(false);
  const [snapshotStatus, setSnapshotStatus] = useState<"loading" | "ready" | "empty">("loading");
  const [frameMs, setFrameMs] = useState(0);
  const [totalMs, setTotalMs] = useState(0);
  const [containerWidth, setContainerWidth] = useState(960);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    point: HeatmapPoint;
    share: number;
  } | null>(null);

  const bounds = useMemo(() => {
    const defaultW = device === "mobile" ? 390 : device === "tablet" ? 768 : 1280;
    const defaultH = device === "mobile" ? 844 : 760;
    let maxX = defaultW;
    let maxY = defaultH;
    for (const p of points) {
      if (p.bx + 80 > maxX) maxX = p.bx + 80;
      if (p.by + 80 > maxY) maxY = p.by + 80;
    }
    return { width: maxX, height: maxY };
  }, [points, device]);

  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  const [viewport, setViewport] = useState(bounds);

  useEffect(() => {
    setViewport((prev) => ({
      width: Math.max(prev.width, bounds.width),
      height: Math.max(prev.height, bounds.height),
    }));
  }, [bounds]);

  const totalClicks = useMemo(() => points.reduce((sum, p) => sum + p.clicks, 0), [points]);

  // Observe responsive container width
  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load real recorded DOM snapshot from MinIO/S3 via rrweb.Replayer
  useEffect(() => {
    let cancelled = false;
    let seekTimer: number | undefined;
    const host = snapshotHostRef.current;
    if (host) host.innerHTML = "";
    replayerRef.current?.destroy();
    replayerRef.current = null;
    setFrameMs(0);
    setTotalMs(0);

    if (!snapshotRef?.session_id) {
      setSnapshotStatus("empty");
      return;
    }

    setSnapshotStatus("loading");
    const load = async () => {
      try {
        const manifest = await replayApi.getRecording(snapshotRef.session_id);
        if (cancelled) return;
        if (!manifest.chunks.length) {
          setSnapshotStatus("empty");
          return;
        }

        const collectedEvents: eventWithTime[] = [];
        const collectedChunks: RawEventChunk[] = [];
        for (let i = 0; i < manifest.chunks.length; i += 4) {
          if (cancelled) return;
          const results = await Promise.all(
            manifest.chunks.slice(i, i + 4).map((c) => fetchAndParseChunk(c.url).catch(() => ({ events: [], chunks: [] }))),
          );
          for (const r of results) {
            collectedEvents.push(...r.events);
            collectedChunks.push(...r.chunks);
          }
        }
        if (collectedChunks.length > 0) {
          collectedEvents.push(...reassembleEventChunks(collectedChunks));
        }
        collectedEvents.sort((a, b) => a.timestamp - b.timestamp);

        const cleaned = sanitizeRrwebEvents(collectedEvents);
        if (!cleaned.some((ev) => ev.type === 2) || cancelled || !snapshotHostRef.current) {
          setSnapshotStatus("empty");
          return;
        }

        const recorded = getRecordedViewport(cleaned, boundsRef.current.width, boundsRef.current.height);
        setViewport({
          width: Math.max(recorded.width, boundsRef.current.width),
          height: Math.max(recorded.height, boundsRef.current.height),
        });

        snapshotHostRef.current.innerHTML = "";
        const replayer = new Replayer(cleaned, {
          root: snapshotHostRef.current,
          skipInactive: false,
          showWarning: false,
          mouseTail: false,
          UNSAFE_replayCanvas: false,
        });
        const iframe = snapshotHostRef.current.querySelector("iframe");
        iframe?.setAttribute("sandbox", "allow-same-origin");
        if (iframe) {
          iframe.style.width = `${recorded.width}px`;
          iframe.style.height = `${recorded.height}px`;
          iframe.style.pointerEvents = "none";
          iframe.style.border = "0";
          iframe.style.background = "#ffffff";
        }
        const wrapper = snapshotHostRef.current.querySelector<HTMLElement>(".replayer-wrapper");
        if (wrapper) {
          wrapper.style.width = `${recorded.width}px`;
          wrapper.style.height = `${recorded.height}px`;
          wrapper.style.transform = "none";
        }
        // Hide the recorded cursor arrow inside the static heatmap snapshot
        const mouseEl = snapshotHostRef.current.querySelector<HTMLElement>(".replayer-mouse");
        if (mouseEl) mouseEl.style.display = "none";

        replayerRef.current = replayer;
        const metaTotal = Math.max(0, Math.round(replayer.getMetaData().totalTime || 0));
        const targetOffset = Math.min(findBestInitialFrameOffset(cleaned), metaTotal);
        setTotalMs(metaTotal);
        setFrameMs(targetOffset);

        // Wait a tick past rrweb's internal 1ms initial snapshot rebuild before seeking
        seekTimer = window.setTimeout(() => {
          if (cancelled || replayerRef.current !== replayer) return;
          replayer.pause(targetOffset);
          setSnapshotStatus("ready");
        }, 40);
      } catch {
        if (!cancelled) setSnapshotStatus("empty");
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (seekTimer !== undefined) window.clearTimeout(seekTimer);
      replayerRef.current?.destroy();
      replayerRef.current = null;
      if (host) host.innerHTML = "";
    };
  }, [snapshotRef?.session_id]);

  const handleFrameChange = (nextMs: number) => {
    setFrameMs(nextMs);
    replayerRef.current?.pause(nextMs);
  };

  // Redraw thermal canvas whenever points, radius, opacity, dots, or viewport change
  useEffect(() => {
    if (!canvasRef.current) return;
    drawThermalHeatmap(canvasRef.current, points, viewport.width, viewport.height, radius, opacity, showDots);
  }, [points, viewport.width, viewport.height, radius, opacity, showDots]);

  const scale = Math.min(1, containerWidth / viewport.width);
  const displayW = Math.round(viewport.width * scale);
  const displayH = Math.round(viewport.height * scale);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / scale;
    const y = (e.clientY - rect.top) / scale;

    let best: HeatmapPoint | null = null;
    let bestDist = 42;
    for (const p of points) {
      const d = Math.hypot(x - (p.bx + 10), y - (p.by + 10));
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    if (!best) {
      setHoverInfo(null);
      return;
    }
    setHoverInfo({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      point: best,
      share: totalClicks > 0 ? Math.round((best.clicks / totalClicks) * 100) : 0,
    });
  };

  return (
    <div style={{ display: "grid", gap: "14px" }}>
      {/* Controls & thermal legend bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          paddingBottom: "12px",
          borderBottom: "1px solid var(--border)",
          fontSize: "12px",
          color: "var(--text-secondary)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "14px" }}>
          <span>
            <b>{totalClicks}</b> total clicks on <b>{urlPath}</b>
          </span>
          <span
            style={{
              padding: "2px 8px",
              borderRadius: "999px",
              background: "var(--surface-soft)",
              fontSize: "11px",
              color: snapshotStatus === "ready" ? "#10b981" : "var(--text-muted)",
            }}
          >
            {snapshotStatus === "ready"
              ? `Live snapshot (${viewport.width}×${viewport.height})`
              : snapshotStatus === "loading"
                ? "Loading page snapshot…"
                : `Coordinate grid (${viewport.width}×${viewport.height})`}
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "14px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            Radius
            <input
              type="range"
              min={26}
              max={90}
              value={radius}
              onChange={(e) => setRadius(Number(e.target.value))}
              style={{ width: "80px", accentColor: "#ef4444" }}
            />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            Opacity
            <input
              type="range"
              min={30}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={(e) => setOpacity(Number(e.target.value) / 100)}
              style={{ width: "80px", accentColor: "#f97316" }}
            />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
            <input type="checkbox" checked={showDots} onChange={(e) => setShowDots(e.target.checked)} />
            Dots
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>Low</span>
            <div
              style={{
                width: "92px",
                height: "8px",
                borderRadius: "999px",
                background: "linear-gradient(90deg, #3b82f6 0%, #06b6d4 28%, #22c55e 52%, #facc15 76%, #f97316 89%, #ef4444 100%)",
              }}
            />
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>High</span>
          </div>
        </div>
      </div>

      {snapshotStatus === "ready" && totalMs > 500 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            fontSize: "12px",
            color: "var(--text-secondary)",
          }}
        >
          <span style={{ whiteSpace: "nowrap", fontWeight: 600 }}>Snapshot frame</span>
          <input
            type="range"
            min={0}
            max={totalMs}
            step={100}
            value={Math.min(frameMs, totalMs)}
            onChange={(e) => handleFrameChange(Number(e.target.value))}
            style={{ flex: 1, accentColor: "#6f65ea" }}
          />
          <span style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: "var(--text-muted)", minWidth: "60px", textAlign: "right" }}>
            {(frameMs / 1000).toFixed(1)}s / {(totalMs / 1000).toFixed(1)}s
          </span>
        </div>
      )}

      {snapshotStatus === "empty" && (
        <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
          No recorded page snapshot chunk found for this URL yet — showing click heat spots at their exact recorded coordinates.
        </div>
      )}

      {/* Scaled viewport stage with snapshot underneath + thermal canvas overlay on top */}
      <div
        ref={outerRef}
        style={{
          width: "100%",
          display: "flex",
          justifyContent: "center",
          background: "#0f172a",
          borderRadius: "12px",
          padding: "12px",
          border: "1px solid var(--border)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "relative",
            width: `${displayW}px`,
            height: `${displayH}px`,
            borderRadius: "8px",
            overflow: "hidden",
            background: "#ffffff",
            boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
          }}
        >
          {/* Background coordinate grid when snapshot is unavailable */}
          {snapshotStatus !== "ready" && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                backgroundImage:
                  "linear-gradient(to right, rgba(148,163,184,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.18) 1px, transparent 1px)",
                backgroundSize: `${Math.max(16, Math.round(64 * scale))}px ${Math.max(16, Math.round(64 * scale))}px`,
                backgroundColor: "#f8fafc",
              }}
            />
          )}

          {/* Recorded page DOM snapshot layer */}
          <div
            ref={snapshotHostRef}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: `${viewport.width}px`,
              height: `${viewport.height}px`,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
              pointerEvents: "none",
              opacity: snapshotStatus === "ready" ? 0.96 : 0,
            }}
          />

          {/* Very light tint so the real recorded page stays crisp under thermal spots */}
          {snapshotStatus === "ready" && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                background: "rgba(15, 23, 42, 0.05)",
                pointerEvents: "none",
              }}
            />
          )}

          {/* Thermal Gaussian canvas layer */}
          <canvas
            ref={canvasRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverInfo(null)}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: `${displayW}px`,
              height: `${displayH}px`,
              cursor: "crosshair",
              zIndex: 5,
            }}
          />

          {/* Hover tooltip */}
          {hoverInfo && (
            <div
              style={{
                position: "absolute",
                left: `${Math.min(displayW - 220, Math.max(8, hoverInfo.x + 14))}px`,
                top: `${Math.max(8, hoverInfo.y - 54)}px`,
                zIndex: 10,
                pointerEvents: "none",
                maxWidth: "220px",
                padding: "8px 10px",
                borderRadius: "8px",
                background: "rgba(15, 23, 42, 0.94)",
                color: "#f8fafc",
                fontSize: "11px",
                lineHeight: 1.4,
                boxShadow: "0 8px 20px rgba(0,0,0,0.35)",
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: "2px" }}>
                {formatSelectorLabel(hoverInfo.point.selector || `(${hoverInfo.point.bx}, ${hoverInfo.point.by})`).label}
              </div>
              <div style={{ color: "#cbd5e1" }}>
                <b>{hoverInfo.point.clicks}</b> {hoverInfo.point.clicks === 1 ? "click" : "clicks"} ({hoverInfo.share}%) · ({hoverInfo.point.bx}, {hoverInfo.point.by})
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
