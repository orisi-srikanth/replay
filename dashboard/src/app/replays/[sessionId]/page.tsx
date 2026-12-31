"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Replayer, type eventWithTime } from "rrweb";
import "rrweb/dist/style.css";
import { AppShell } from "@/components/app-shell";
import { replayApi, type SessionEvent, type SessionSummary } from "@/lib/api";
import {
  cleanMeta,
  fmtDuration,
  fmtTime,
  formatDeviceLine,
  parseUtcMs,
  safeMs,
} from "@/lib/format";

const SPEEDS = [1, 2, 4, 8] as const;

const MARKER_COLORS: Record<string, string> = {
  click: "#38bdf8",
  rage_click: "#f43f5e",
  dead_click: "#f59e0b",
  error_click: "#dc2626",
  error: "#ef4444",
  page_view: "#10b981",
  custom: "#8b5cf6",
};

interface RawEventChunk {
  event_id: string;
  event_type: string;
  chunk_index: number;
  total_chunks: number;
  payload_chunk: string;
}

interface ParsedBatchResult {
  events: eventWithTime[];
  chunks: RawEventChunk[];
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
    const blobStream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(blobStream).text();
  }
  return new TextDecoder("utf-8").decode(bytes);
}

async function fetchAndParseChunk(url: string): Promise<ParsedBatchResult> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chunk fetch failed (${res.status})`);
  const text = await decodeChunkBytes(await res.arrayBuffer());

  const events: eventWithTime[] = [];
  const chunks: RawEventChunk[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as {
        events?: unknown[];
        event_chunks?: RawEventChunk[];
      };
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
    const joined = list.map((c) => c.payload_chunk).join("");
    try {
      const data = JSON.parse(joined) as { event?: unknown };
      const ev = unwrapRrwebEvent(data.event ?? data);
      if (ev) out.push(ev);
    } catch {
      // skip incomplete/corrupted chunk group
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
        // Keep a single leading doctype only on the initial full snapshot; strip
        // doctypes from later snapshots so rebuildFullSnapshot cannot throw
        // HierarchyRequestError ("Can't insert a doctype after the root element")
        // inside a sandboxed iframe.
        const nextChildren = !seenFirstSnapshot && doctypes.length > 0
          ? [doctypes[0], ...others]
          : others;
        seenFirstSnapshot = true;
        out.push({
          ...ev,
          data: {
            ...data,
            node: {
              ...node,
              compatMode: "CSS1Compat",
              childNodes: nextChildren,
            },
          },
        } as eventWithTime);
        continue;
      }
      seenFirstSnapshot = true;
    }
    out.push(ev);
  }
  return out;
}

function getRecordedViewport(events: eventWithTime[]): { width: number; height: number } {
  for (const ev of events) {
    if (ev.type === 4) {
      const d = ev.data as { width?: number; height?: number } | undefined;
      if (d && Number(d.width) > 0 && Number(d.height) > 0) {
        return { width: Number(d.width), height: Number(d.height) };
      }
    }
  }
  return { width: 1280, height: 720 };
}

function fitReplayerToContainer(
  container: HTMLDivElement | null,
  viewport: { width: number; height: number },
): void {
  if (!container) return;
  const wrapper = container.querySelector<HTMLElement>(".replayer-wrapper");
  if (!wrapper) return;
  const iframe = wrapper.querySelector<HTMLIFrameElement>("iframe");

  const w = Number(iframe?.getAttribute("width")) || viewport.width || 1280;
  const h = Number(iframe?.getAttribute("height")) || viewport.height || 720;
  const cw = container.clientWidth;
  const ch = container.clientHeight;
  if (w <= 0 || h <= 0 || cw <= 0 || ch <= 0) return;

  wrapper.style.width = `${w}px`;
  wrapper.style.height = `${h}px`;
  wrapper.style.flexShrink = "0";
  if (iframe) {
    iframe.style.width = `${w}px`;
    iframe.style.height = `${h}px`;
  }

  const scale = Math.min(cw / w, ch / h);
  wrapper.style.transformOrigin = "center center";
  wrapper.style.transform = `scale(${scale})`;
}

function ReplayViewerInner() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const searchParams = useSearchParams();
  const initialMs = safeMs(Number(searchParams.get("t") ?? "0"));
  const queryProjectId = Number(searchParams.get("projectId") ?? "0");
  const sessionNum = searchParams.get("n");
  const displayTitle = sessionNum && /^\d+$/.test(sessionNum) ? `Session ${sessionNum}` : "Session Replay";

  const stageRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const replayerRef = useRef<Replayer | null>(null);
  const viewportRef = useRef<{ width: number; height: number }>({ width: 1280, height: 720 });

  const [projectId, setProjectId] = useState<number | undefined>(
    Number.isInteger(queryProjectId) && queryProjectId > 0 ? queryProjectId : undefined,
  );
  const [projectName, setProjectName] = useState<string | undefined>(undefined);
  const [session, setSession] = useState<SessionSummary | null>(null);
  const [pages, setPages] = useState<Array<{ page_seq: number; url_path: string; entered_at: string }>>([]);
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [skipInactive, setSkipInactive] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [totalMs, setTotalMs] = useState(1000);
  const [statusMessage, setStatusMessage] = useState<string>("Loading replay…");
  const [tab, setTab] = useState<"events" | "pages" | "errors" | "info">("events");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId) return;
    replayApi.getProject(projectId).then((r) => setProjectName(r.project.name)).catch(() => {});
  }, [projectId]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      window.setTimeout(() => fitReplayerToContainer(containerRef.current, viewportRef.current), 60);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;

    const boot = async () => {
      try {
        setStatusMessage("Loading replay…");
        const [meta, timeline, manifest] = await Promise.all([
          replayApi.getSession(sessionId),
          replayApi.getSessionEvents(sessionId, 2000, 0),
          replayApi.getRecording(sessionId),
        ]);
        if (cancelled) return;
        setSession(meta.session);
        setPages(meta.pages);
        setEvents(timeline.events);

        const resolvedProjectId = Number(meta.session.project_id);
        if (Number.isInteger(resolvedProjectId) && resolvedProjectId > 0) {
          setProjectId(resolvedProjectId);
        }

        const fallbackDuration = Math.max(1000, safeMs(meta.session.duration_ms));
        setTotalMs(fallbackDuration);

        if (!manifest.chunks.length || !containerRef.current) {
          setStatusMessage("No recording chunks stored for this session yet.");
          return;
        }

        const collectedEvents: eventWithTime[] = [];
        const collectedChunks: RawEventChunk[] = [];

        for (let i = 0; i < manifest.chunks.length; i += 4) {
          if (cancelled) return;
          const batch = manifest.chunks.slice(i, i + 4);
          const results = await Promise.all(
            batch.map((c) => fetchAndParseChunk(c.url).catch(() => ({ events: [], chunks: [] }))),
          );
          for (const res of results) {
            collectedEvents.push(...res.events);
            collectedChunks.push(...res.chunks);
          }
        }

        if (collectedChunks.length > 0) {
          collectedEvents.push(...reassembleEventChunks(collectedChunks));
        }

        collectedEvents.sort((a, b) => a.timestamp - b.timestamp);

        const cleanedEvents = sanitizeRrwebEvents(collectedEvents);
        const hasFullSnapshot = cleanedEvents.some((ev) => ev.type === 2);
        if (!cleanedEvents.length || !hasFullSnapshot) {
          setStatusMessage("No DOM snapshot found in this recording.");
          return;
        }

        if (cancelled || !containerRef.current) return;

        const recordedViewport = getRecordedViewport(cleanedEvents);
        viewportRef.current = recordedViewport;

        containerRef.current.innerHTML = "";
        const replayer = new Replayer(cleanedEvents, {
          root: containerRef.current,
          skipInactive: true,
          inactivePeriodThreshold: 5000,
          speed: 1,
          showWarning: false,
          mouseTail: true,
          UNSAFE_replayCanvas: false,
        });
        containerRef.current.querySelector("iframe")?.setAttribute("sandbox", "allow-same-origin");
        replayerRef.current = replayer;

        const metaTotal = safeMs(replayer.getMetaData().totalTime);
        const resolvedTotal = Math.max(1000, metaTotal || fallbackDuration);
        setTotalMs(resolvedTotal);

        fitReplayerToContainer(containerRef.current, recordedViewport);
        resizeObserver = new ResizeObserver(() => fitReplayerToContainer(containerRef.current, viewportRef.current));
        resizeObserver.observe(containerRef.current);

        window.setTimeout(() => fitReplayerToContainer(containerRef.current, viewportRef.current), 120);

        const clampedStart = Math.min(initialMs, resolvedTotal);
        replayer.play(clampedStart);
        setCurrentMs(clampedStart);
        setPlaying(true);

        replayer.on("finish", () => {
          setPlaying(false);
          setCurrentMs(resolvedTotal);
        });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load replay");
      }
    };

    void boot();
    const timer = window.setInterval(() => {
      const r = replayerRef.current;
      if (!r) return;
      const t = r.getCurrentTime();
      if (Number.isFinite(t)) setCurrentMs(Math.max(0, t));
    }, 80);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      resizeObserver?.disconnect();
      replayerRef.current?.destroy();
      replayerRef.current = null;
    };
  }, [sessionId, initialMs]);

  const safeTotal = Math.max(1000, safeMs(totalMs));
  const safeCurrent = Math.min(safeMs(currentMs), safeTotal);
  const progressPct = Math.max(0, Math.min(100, (safeCurrent / safeTotal) * 100));

  const togglePlay = useCallback(() => {
    const r = replayerRef.current;
    if (!r) return;
    if (playing) {
      r.pause();
      setPlaying(false);
    } else {
      const cur = safeMs(r.getCurrentTime());
      const startAt = cur >= safeTotal - 200 ? 0 : cur;
      r.play(startAt);
      setCurrentMs(startAt);
      setPlaying(true);
    }
  }, [playing, safeTotal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay]);

  const changeSpeed = (s: number) => {
    setSpeed(s);
    replayerRef.current?.setConfig({ speed: s });
  };

  const toggleSkip = () => {
    const next = !skipInactive;
    setSkipInactive(next);
    replayerRef.current?.setConfig({ skipInactive: next });
  };

  const seekTo = (ms: number) => {
    const r = replayerRef.current;
    if (!r) return;
    const clamped = Math.max(0, Math.min(safeTotal, safeMs(ms)));
    if (playing) r.play(clamped);
    else r.pause(clamped);
    setCurrentMs(clamped);
  };

  const toggleFullscreen = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await stageRef.current?.requestFullscreen?.();
    }
  };

  const shareLink = async () => {
    const url = `${window.location.origin}/replays/${sessionId}${projectId ? `?projectId=${projectId}&t=${Math.round(safeCurrent)}` : `?t=${Math.round(safeCurrent)}`}`;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const startEpoch = session ? parseUtcMs(session.started_at) : 0;
  const errorsOnly = events.filter((e) => e.event_type === "error" || e.event_type === "error_click");
  const backHref = projectId ? `/projects/${projectId}/sessions` : "/projects";
  const subtitleParts = [
    session ? formatDeviceLine(session) : "",
    fmtDuration(safeTotal),
    pages.length > 0 ? `${pages.length} ${pages.length === 1 ? "page" : "pages"}` : "",
  ].filter(Boolean);

  return (
    <AppShell
      projectId={projectId}
      projectName={projectName}
      activeTab="sessions"
      breadcrumbLabel={displayTitle}
    >
      <div style={{ display: "grid", gap: "16px" }}>
        <div style={{ display: "grid", gap: "8px" }}>
          <Link
            href={backHref}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              width: "fit-content",
              fontSize: "13px",
              fontWeight: 600,
              color: "var(--text-secondary)",
              textDecoration: "none",
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5" />
              <path d="m12 19-7-7 7-7" />
            </svg>
            Back to Sessions
          </Link>

          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
            <div>
              <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 800, letterSpacing: "-0.4px" }} title={sessionId}>
                {displayTitle}
              </h1>
              <p style={{ margin: "2px 0 0", fontSize: "13px", color: "var(--text-secondary)" }}>
                {subtitleParts.join(" · ") || "Session replay"}
              </p>
            </div>
            <button
              type="button"
              className="button button-quiet button-small"
              style={{ border: "1px solid var(--border)", color: "var(--text-primary)", background: "var(--surface)" }}
              onClick={() => void shareLink()}
            >
              {copied ? "Copied!" : `Share @ ${fmtTime(safeCurrent)}`}
            </button>
          </div>
        </div>

        {error && (
          <div style={{ padding: "12px 16px", borderRadius: "10px", border: "1px solid #efc6cc", background: "#fff5f6", color: "#8d1d32", fontSize: "13px" }}>
            {error}
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 310px", gap: "16px", alignItems: "start" }}>
          <div
            ref={stageRef}
            style={{
              display: "grid",
              gap: "12px",
              gridTemplateRows: isFullscreen ? "minmax(0, 1fr) auto auto" : "auto auto auto",
              background: isFullscreen ? "#0b0e17" : "transparent",
              padding: isFullscreen ? "14px 18px" : "0",
              height: isFullscreen ? "100vh" : "auto",
            }}
          >
            <div
              ref={containerRef}
              style={{
                width: "100%",
                height: isFullscreen ? "100%" : "clamp(380px, 60vh, 660px)",
                overflow: "hidden",
                borderRadius: isFullscreen ? "10px" : "14px",
                border: isFullscreen ? "none" : "1px solid var(--border)",
                background: "#111520",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                position: "relative",
              }}
            >
              <span style={{ fontSize: "13px", color: "#9aa3b8" }}>{statusMessage}</span>
            </div>

            {/* YouTube-style interactive progress bar with moving fill + scrubber dot */}
            <div style={{ position: "relative", height: "26px", display: "flex", alignItems: "center", userSelect: "none" }}>
              {/* Background track */}
              <div style={{ position: "relative", width: "100%", height: "6px", borderRadius: "999px", background: isFullscreen ? "rgba(255,255,255,0.2)" : "var(--border)" }}>
                {/* Filled progress line */}
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: `${progressPct}%`,
                    borderRadius: "999px",
                    background: "linear-gradient(90deg, #6f65ea, #8b5cf6)",
                    transition: playing ? "width 80ms linear" : "none",
                  }}
                />
                {/* Event markers */}
                {events.map((ev) => {
                  const color = MARKER_COLORS[ev.event_type];
                  if (!color || !Number.isFinite(startEpoch) || startEpoch <= 0) return null;
                  const rel = Math.max(0, Math.min(100, (safeMs(parseUtcMs(ev.ts) - startEpoch) / safeTotal) * 100));
                  return (
                    <span
                      key={ev.event_id || `${ev.ts}-${ev.event_type}`}
                      title={`${ev.event_type} · ${fmtTime(parseUtcMs(ev.ts) - startEpoch)}`}
                      style={{
                        position: "absolute",
                        top: "-7px",
                        transform: "translateX(-50%)",
                        left: `${rel}%`,
                        width: "6px",
                        height: "6px",
                        borderRadius: "999px",
                        background: color,
                        pointerEvents: "none",
                      }}
                    />
                  );
                })}
                {/* Moving YouTube-style circular thumb dot */}
                <div
                  style={{
                    position: "absolute",
                    top: "50%",
                    left: `${progressPct}%`,
                    transform: "translate(-50%, -50%)",
                    width: "15px",
                    height: "15px",
                    borderRadius: "999px",
                    background: "#ffffff",
                    border: "3px solid #6f65ea",
                    boxShadow: "0 2px 6px rgba(111,101,234,0.45)",
                    transition: playing ? "left 80ms linear" : "none",
                    pointerEvents: "none",
                  }}
                />
              </div>
              <input
                type="range"
                aria-label="Seek replay timeline"
                min={0}
                max={safeTotal}
                value={safeCurrent}
                onChange={(e) => seekTo(Number(e.target.value))}
                style={{ position: "absolute", inset: 0, width: "100%", opacity: 0, cursor: "pointer", margin: 0 }}
              />
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "10px",
                padding: "11px 14px",
                borderRadius: "12px",
                border: isFullscreen ? "1px solid rgba(255,255,255,0.14)" : "1px solid var(--border)",
                background: isFullscreen ? "#171c2b" : "var(--surface)",
                color: isFullscreen ? "#f1f5f9" : "var(--text-primary)",
                fontSize: "12px",
              }}
            >
              <button type="button" className="button button-primary button-small" onClick={togglePlay} style={{ minWidth: "74px" }}>
                {playing ? "Pause" : safeCurrent >= safeTotal - 200 ? "Replay" : "Play"}
              </button>
              <span style={{ fontFamily: "monospace", fontSize: "12px", opacity: 0.85 }}>
                {fmtTime(safeCurrent)} / {fmtDuration(safeTotal)}
              </span>
              <div style={{ display: "flex", gap: "4px" }}>
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => changeSpeed(s)}
                    style={{
                      padding: "4px 9px",
                      borderRadius: "7px",
                      border: "1px solid var(--border)",
                      background: speed === s ? "#6f65ea" : isFullscreen ? "#23293d" : "var(--surface-soft)",
                      color: speed === s ? "#fff" : isFullscreen ? "#e2e8f0" : "var(--text-primary)",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {s}×
                  </button>
                ))}
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: "6px", marginLeft: "auto", cursor: "pointer" }}>
                <input type="checkbox" checked={skipInactive} onChange={toggleSkip} />
                Skip inactivity (&gt;5s)
              </label>
              <button
                type="button"
                className="button button-quiet button-small"
                style={{ border: "1px solid var(--border)", color: isFullscreen ? "#f1f5f9" : "var(--text-primary)" }}
                onClick={() => void toggleFullscreen()}
              >
                {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              </button>
            </div>
          </div>

          <aside style={{ borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)", display: "flex", flexDirection: "column", maxHeight: "640px", overflow: "hidden" }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", borderBottom: "1px solid var(--border)", fontSize: "12px" }}>
              {(["events", "pages", "errors", "info"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  style={{
                    padding: "10px 4px",
                    textTransform: "capitalize",
                    background: "none",
                    border: 0,
                    borderBottom: tab === t ? "2px solid var(--purple)" : "2px solid transparent",
                    color: tab === t ? "var(--purple)" : "var(--text-secondary)",
                    fontWeight: tab === t ? 700 : 500,
                    cursor: "pointer",
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
            <div style={{ padding: "12px", overflowY: "auto", display: "grid", gap: "8px", fontSize: "12px" }}>
              {tab === "events" && events.map((ev) => (
                <button
                  key={ev.event_id || `${ev.ts}-${ev.batch_seq}`}
                  type="button"
                  onClick={() => startEpoch > 0 && seekTo(parseUtcMs(ev.ts) - startEpoch)}
                  style={{ width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: "8px", border: "1px solid var(--border-soft)", background: "var(--field-bg)", color: "var(--text-primary)", cursor: "pointer" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <b>{ev.event_type}</b>
                    <span style={{ color: "var(--text-muted)" }}>{startEpoch > 0 ? fmtTime(parseUtcMs(ev.ts) - startEpoch) : ""}</span>
                  </div>
                  <p style={{ margin: "2px 0 0", color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.selector || ev.url_path}</p>
                </button>
              ))}
              {tab === "pages" && pages.map((p) => (
                <div key={p.page_seq} style={{ padding: "8px 10px", borderRadius: "8px", border: "1px solid var(--border-soft)" }}>
                  <span style={{ color: "var(--text-muted)" }}>#{p.page_seq}</span> <span style={{ fontFamily: "monospace" }}>{p.url_path}</span>
                </div>
              ))}
              {tab === "errors" && (
                errorsOnly.length === 0 ? (
                  <p style={{ margin: "12px 4px", color: "var(--text-muted)", textAlign: "center" }}>No errors in this session.</p>
                ) : errorsOnly.map((ev) => (
                  <button
                    key={ev.event_id}
                    type="button"
                    onClick={() => startEpoch > 0 && seekTo(parseUtcMs(ev.ts) - startEpoch)}
                    style={{ width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: "8px", border: "1px solid #efc6cc", background: "#fff5f6", color: "#8d1d32", cursor: "pointer" }}
                  >
                    <b>{ev.event_type}</b>
                    <p style={{ margin: "2px 0 0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.props?.message || ev.selector}</p>
                  </button>
                ))
              )}
              {tab === "info" && session && (
                <dl style={{ margin: 0, display: "grid", gap: "10px" }}>
                  <div><dt style={{ color: "var(--text-muted)" }}>Session ID</dt><dd style={{ margin: 0, fontFamily: "monospace", fontSize: "11px", wordBreak: "break-all" }}>{session.session_id}</dd></div>
                  <div><dt style={{ color: "var(--text-muted)" }}>Device</dt><dd style={{ margin: 0 }}>{formatDeviceLine(session)}</dd></div>
                  <div><dt style={{ color: "var(--text-muted)" }}>Country</dt><dd style={{ margin: 0 }}>{cleanMeta(session.country).toUpperCase() || "—"}</dd></div>
                  <div><dt style={{ color: "var(--text-muted)" }}>Entry</dt><dd style={{ margin: 0, fontFamily: "monospace", wordBreak: "break-all" }}>{session.entry_url || "/"}</dd></div>
                  <div><dt style={{ color: "var(--text-muted)" }}>Frustration</dt><dd style={{ margin: 0 }}>{Number.isFinite(session.frustration) ? session.frustration.toFixed(2) : "0.00"}</dd></div>
                  <div><dt style={{ color: "var(--text-muted)" }}>Rage / Dead / Err</dt><dd style={{ margin: 0 }}>{session.rage_clicks} / {session.dead_clicks} / {session.error_clicks}</dd></div>
                </dl>
              )}
            </div>
          </aside>
        </div>
      </div>
    </AppShell>
  );
}

export default function ReplayViewerPage() {
  return (
    <Suspense fallback={<div style={{ padding: "32px", fontSize: "14px", opacity: 0.7 }}>Loading replay…</div>}>
      <ReplayViewerInner />
    </Suspense>
  );
}
