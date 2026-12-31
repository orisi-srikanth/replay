"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/app-shell";
import { replayApi, type Project, type SavedSegment, type SessionSummary } from "@/lib/api";
import { fmtDuration, formatDeviceLine, formatSessionDate } from "@/lib/format";

interface FilterState {
  from: string;
  to: string;
  device: string;
  browser: string;
  country: string;
  urlVisited: string;
  minFrustration: string;
  hasError: boolean;
  hasRageClick: boolean;
}

const EMPTY_FILTERS: FilterState = {
  from: "",
  to: "",
  device: "",
  browser: "",
  country: "",
  urlVisited: "",
  minFrustration: "",
  hasError: false,
  hasRageClick: false,
};

function buildQueryParams(f: FilterState, cursor?: string): Record<string, string | undefined> {
  const structured: Array<{ field: string; op: string; value: string | boolean }> = [];
  if (f.urlVisited.trim()) {
    structured.push({ field: "url_visited", op: "contains", value: f.urlVisited.trim() });
  }
  if (f.hasRageClick) {
    structured.push({ field: "has_rage_click", op: "eq", value: true });
  }
  return {
    from: f.from || undefined,
    to: f.to || undefined,
    device: f.device || undefined,
    browser: f.browser.trim() || undefined,
    country: f.country.trim().toUpperCase() || undefined,
    min_frustration: f.minFrustration || undefined,
    has_error: f.hasError ? "true" : undefined,
    filters: structured.length > 0 ? JSON.stringify(structured) : undefined,
    cursor,
    limit: "50",
  };
}

const fieldStyle = {
  padding: "8px 12px",
  borderRadius: "9px",
  border: "1px solid var(--border)",
  background: "var(--field-bg)",
  color: "var(--field-text)",
  fontSize: "13px",
};

export default function SessionsPage() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);

  const [project, setProject] = useState<Project | null>(null);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [segments, setSegments] = useState<SavedSegment[]>([]);
  const [segmentName, setSegmentName] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = async (activeFilters: FilterState, nextCursor?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await replayApi.listSessions(projectId, buildQueryParams(activeFilters, nextCursor));
      setSessions((prev) => (nextCursor ? [...prev, ...res.sessions] : res.sessions));
      setCursor(res.next_cursor);
      setHasMore(res.has_more);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load sessions");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!Number.isInteger(projectId) || projectId <= 0) return;
    replayApi.getProject(projectId).then((r) => setProject(r.project)).catch(() => {});
    replayApi.listSegments(projectId).then((r) => setSegments(r.segments)).catch(() => {});
    void loadSessions(EMPTY_FILTERS);
  }, [projectId]);

  const handleApply = (e: FormEvent) => {
    e.preventDefault();
    setStatus(null);
    void loadSessions(filters);
  };

  const handleSaveSegment = async () => {
    if (!segmentName.trim()) return;
    setStatus(null);
    setError(null);
    try {
      await replayApi.createSegment(projectId, segmentName.trim(), filters as unknown as Record<string, unknown>);
      setSegmentName("");
      setStatus("Saved segment successfully.");
      const res = await replayApi.listSegments(projectId);
      setSegments(res.segments);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save segment");
    }
  };

  const applySegment = (seg: SavedSegment) => {
    const next: FilterState = { ...EMPTY_FILTERS, ...(seg.filter as Partial<FilterState>) };
    setFilters(next);
    setStatus(`Applied segment: ${seg.name}`);
    void loadSessions(next);
  };

  return (
    <AppShell projectId={projectId} projectName={project?.name} activeTab="sessions">
      <div style={{ display: "grid", gap: "20px" }}>
        <div>
          <h1 style={{ margin: 0, font: '800 28px/1.2 "Manrope", sans-serif', letterSpacing: "-0.7px" }}>Sessions</h1>
          <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-secondary)" }}>
            Browse, filter, and watch recorded user sessions.
          </p>
        </div>

        {status && <div style={{ padding: "10px 14px", borderRadius: "10px", border: "1px solid #b5e4cf", background: "#eefaf4", color: "#1d6c4d", fontSize: "13px" }}>{status}</div>}
        {error && <div style={{ padding: "10px 14px", borderRadius: "10px", border: "1px solid #efc6cc", background: "#fff5f6", color: "#8d1d32", fontSize: "13px" }}>{error}</div>}

        {segments.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)" }}>Saved segments:</span>
            {segments.map((seg) => (
              <button
                key={seg.id}
                type="button"
                onClick={() => applySegment(seg)}
                style={{ padding: "5px 12px", borderRadius: "999px", border: "1px solid var(--purple)", background: "var(--hover-bg)", color: "var(--purple)", fontSize: "12px", fontWeight: 600 }}
              >
                {seg.name}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={handleApply} style={{ padding: "18px", borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)", display: "grid", gap: "12px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "10px" }}>
            <label style={{ display: "grid", gap: "4px", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)" }}>
              From
              <input type="date" aria-label="From date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} style={fieldStyle} />
            </label>
            <label style={{ display: "grid", gap: "4px", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)" }}>
              To
              <input type="date" aria-label="To date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} style={fieldStyle} />
            </label>
            <select value={filters.device} onChange={(e) => setFilters({ ...filters, device: e.target.value })} style={fieldStyle}>
              <option value="">All devices</option>
              <option value="desktop">Desktop</option>
              <option value="mobile">Mobile</option>
              <option value="tablet">Tablet</option>
            </select>
            <input value={filters.urlVisited} onChange={(e) => setFilters({ ...filters, urlVisited: e.target.value })} placeholder="URL contains (/pricing)" style={fieldStyle} />
            <input value={filters.browser} onChange={(e) => setFilters({ ...filters, browser: e.target.value })} placeholder="Browser" style={fieldStyle} />
            <input value={filters.country} onChange={(e) => setFilters({ ...filters, country: e.target.value })} placeholder="Country (US, IN)" maxLength={2} style={fieldStyle} />
            <input type="number" step="0.1" value={filters.minFrustration} onChange={(e) => setFilters({ ...filters, minFrustration: e.target.value })} placeholder="Min frustration" style={fieldStyle} />
            <div style={{ display: "flex", alignItems: "center", gap: "14px", fontSize: "13px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input type="checkbox" checked={filters.hasError} onChange={(e) => setFilters({ ...filters, hasError: e.target.checked })} /> Has error
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <input type="checkbox" checked={filters.hasRageClick} onChange={(e) => setFilters({ ...filters, hasRageClick: e.target.checked })} /> Rage
              </label>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "10px", alignItems: "center" }}>
            <div style={{ display: "flex", gap: "8px" }}>
              <button type="submit" disabled={loading} className="button button-primary button-small">
                {loading ? "Loading..." : "Apply Filters"}
              </button>
              <button type="button" className="button button-quiet button-small" style={{ borderColor: "var(--border)", color: "var(--text-primary)" }} onClick={() => { setFilters(EMPTY_FILTERS); void loadSessions(EMPTY_FILTERS); }}>
                Reset
              </button>
            </div>
            <div style={{ display: "flex", gap: "8px" }}>
              <input value={segmentName} onChange={(e) => setSegmentName(e.target.value)} placeholder="Save filter as..." style={fieldStyle} />
              <button type="button" className="button button-dark button-small" onClick={() => void handleSaveSegment()}>
                Save Segment
              </button>
            </div>
          </div>
        </form>

        <div style={{ borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)", overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "13px" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", fontSize: "12px" }}>
                <th style={{ padding: "12px 16px" }}>Session</th>
                <th style={{ padding: "12px 16px" }}>Device / Location</th>
                <th style={{ padding: "12px 16px" }}>Duration</th>
                <th style={{ padding: "12px 16px" }}>Pages</th>
                <th style={{ padding: "12px 16px" }}>Insights</th>
                <th style={{ padding: "12px 16px" }}>Frustration</th>
                <th style={{ padding: "12px 16px", textAlign: "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: "28px", textAlign: "center", color: "var(--text-muted)" }}>
                    {loading ? "Loading sessions..." : "No sessions recorded yet."}
                  </td>
                </tr>
              ) : sessions.map((s, idx) => {
                const sessionNum = idx + 1;
                const replayHref = `/replays/${s.session_id}?projectId=${projectId}&n=${sessionNum}`;
                const hasInsights = s.rage_clicks > 0 || s.dead_clicks > 0 || s.error_count > 0;
                const dateLabel = formatSessionDate(s.started_at);
                const subPath = s.entry_url && s.entry_url !== "/" ? s.entry_url : "";
                return (
                  <tr key={s.session_id} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                    <td style={{ padding: "14px 16px" }}>
                      <Link href={replayHref} title={s.session_id} style={{ color: "var(--purple)", fontWeight: 700, fontSize: "13px", textDecoration: "none" }}>
                        Session {sessionNum}
                      </Link>
                      <p style={{ margin: "3px 0 0", fontSize: "12px", color: "var(--text-secondary)", maxWidth: "280px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {subPath && dateLabel ? `${subPath} · ${dateLabel}` : dateLabel || subPath || "Recorded session"}
                      </p>
                    </td>
                    <td style={{ padding: "14px 16px", fontSize: "12px", color: "var(--text-primary)" }}>
                      {formatDeviceLine(s)}
                    </td>
                    <td style={{ padding: "14px 16px", fontSize: "13px", fontWeight: 600 }}>
                      {fmtDuration(s.duration_ms)}
                    </td>
                    <td style={{ padding: "14px 16px", fontSize: "13px" }}>{s.page_count}</td>
                    <td style={{ padding: "14px 16px", fontSize: "11px" }}>
                      {!hasInsights ? (
                        <span style={{ color: "var(--text-muted)" }}>—</span>
                      ) : (
                        <>
                          {s.rage_clicks > 0 && <span style={{ marginRight: "4px", padding: "2px 7px", borderRadius: "6px", background: "#fff5eb", color: "#b55d1c", fontWeight: 600 }}>Rage {s.rage_clicks}</span>}
                          {s.dead_clicks > 0 && <span style={{ marginRight: "4px", padding: "2px 7px", borderRadius: "6px", background: "var(--surface-soft)", color: "var(--text-secondary)", fontWeight: 600 }}>Dead {s.dead_clicks}</span>}
                          {s.error_count > 0 && <span style={{ padding: "2px 7px", borderRadius: "6px", background: "#fff1f2", color: "#be123c", fontWeight: 600 }}>Error {s.error_count}</span>}
                        </>
                      )}
                    </td>
                    <td style={{ padding: "14px 16px", fontSize: "13px", fontWeight: 600 }}>
                      {Number.isFinite(s.frustration) ? s.frustration.toFixed(1) : "0.0"}
                    </td>
                    <td style={{ padding: "14px 16px", textAlign: "right" }}>
                      <Link
                        href={replayHref}
                        title="Watch replay"
                        aria-label="Watch replay"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: "36px",
                          height: "36px",
                          borderRadius: "999px",
                          background: "var(--purple)",
                          color: "#ffffff",
                          boxShadow: "0 4px 12px rgba(111, 101, 234, 0.3)",
                          textDecoration: "none",
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ marginLeft: "2px" }}>
                          <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" />
                        </svg>
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {hasMore && cursor && (
          <div>
            <button type="button" className="button button-quiet button-small" style={{ borderColor: "var(--border)", color: "var(--text-primary)" }} onClick={() => void loadSessions(filters, cursor)} disabled={loading}>
              Load more
            </button>
          </div>
        )}
      </div>
    </AppShell>
  );
}
