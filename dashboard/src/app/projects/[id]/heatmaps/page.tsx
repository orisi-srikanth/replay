"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/app-shell";
import { HeatmapCanvas, type HeatmapPoint } from "@/components/heatmap-canvas";
import { replayApi } from "@/lib/api";
import { formatSelectorLabel } from "@/lib/format";

function heatColor(ratio: number): string {
  if (ratio >= 0.75) return "#ef4444";
  if (ratio >= 0.5) return "#f97316";
  if (ratio >= 0.25) return "#6f65ea";
  return "#38bdf8";
}

export default function HeatmapsPage() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);
  const validId = Number.isInteger(projectId) && projectId > 0;

  const [urlInput, setUrlInput] = useState("/");
  const [urlPath, setUrlPath] = useState("/");
  const [device, setDevice] = useState("desktop");
  const [type, setType] = useState<"click" | "scroll">("click");
  const [viewMode, setViewMode] = useState<"heatmap" | "list">("heatmap");

  const projectQuery = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => replayApi.getProject(projectId).then((r) => r.project),
    enabled: validId,
  });

  const heatmapQuery = useQuery({
    queryKey: ["heatmaps", projectId, urlPath, device, type],
    queryFn: () => replayApi.getHeatmaps(projectId, urlPath, device, type),
    enabled: validId,
  });

  const buckets = heatmapQuery.data?.buckets ?? [];
  const snapshotRef = heatmapQuery.data?.snapshot_ref ?? null;
  const error = heatmapQuery.error ?? projectQuery.error;
  const scrollData = buckets.map((b) => ({
    depth: `${String(b.depth_bucket)}%`,
    sessions: Number(b.sessions ?? 0),
  }));

  const heatPoints: HeatmapPoint[] = buckets
    .map((b) => ({
      selector: String(b.selector ?? ""),
      bx: Number(b.bx ?? 0),
      by: Number(b.by ?? 0),
      clicks: Number(b.clicks ?? 0),
    }))
    .filter((p) => p.clicks > 0);

  const clickRows = buckets.slice(0, 40).map((b) => {
    const raw = String(b.selector || `(${b.bx}, ${b.by})`);
    const clicks = Number(b.clicks ?? 0);
    return { raw, clicks, ...formatSelectorLabel(raw) };
  });
  const totalClicks = clickRows.reduce((sum, r) => sum + r.clicks, 0);
  const maxClicks = Math.max(1, ...clickRows.map((r) => r.clicks));

  return (
    <AppShell projectId={projectId} projectName={projectQuery.data?.name} activeTab="heatmaps">
      <div style={{ display: "grid", gap: "20px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", justifyContent: "space-between", gap: "14px" }}>
          <div>
            <h1 style={{ margin: 0, font: '800 28px/1.2 "Manrope", sans-serif', letterSpacing: "-0.7px" }}>Heatmaps</h1>
            <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-secondary)" }}>
              See where visitors click most and how far they scroll on each page.
            </p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="/pricing"
              style={{ padding: "8px 12px", borderRadius: "9px", border: "1px solid var(--border)", background: "var(--field-bg)", color: "var(--field-text)", fontSize: "13px" }}
            />
            <select
              value={device}
              onChange={(e) => setDevice(e.target.value)}
              style={{ padding: "8px 12px", borderRadius: "9px", border: "1px solid var(--border)", background: "var(--field-bg)", color: "var(--field-text)", fontSize: "13px" }}
            >
              <option value="desktop">Desktop</option>
              <option value="mobile">Mobile</option>
              <option value="tablet">Tablet</option>
            </select>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as "click" | "scroll")}
              style={{ padding: "8px 12px", borderRadius: "9px", border: "1px solid var(--border)", background: "var(--field-bg)", color: "var(--field-text)", fontSize: "13px" }}
            >
              <option value="click">Click map</option>
              <option value="scroll">Scroll depth</option>
            </select>
            <button type="button" className="button button-primary button-small" onClick={() => setUrlPath(urlInput.trim() || "/")}>
              Load
            </button>
            {type === "click" && (
              <div style={{ display: "inline-flex", borderRadius: "9px", border: "1px solid var(--border)", overflow: "hidden", background: "var(--surface-soft)" }}>
                <button
                  type="button"
                  onClick={() => setViewMode("heatmap")}
                  style={{
                    padding: "7px 12px",
                    fontSize: "12px",
                    fontWeight: 700,
                    border: 0,
                    cursor: "pointer",
                    background: viewMode === "heatmap" ? "var(--surface)" : "transparent",
                    color: viewMode === "heatmap" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  Heatmap
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  style={{
                    padding: "7px 12px",
                    fontSize: "12px",
                    fontWeight: 700,
                    border: 0,
                    cursor: "pointer",
                    background: viewMode === "list" ? "var(--surface)" : "transparent",
                    color: viewMode === "list" ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  Top Elements
                </button>
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="form-message error" role="alert">
            {error instanceof Error ? error.message : "Failed to load heatmap"}
          </div>
        )}

        <div style={{ padding: "22px", borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)", display: "grid", gap: "14px" }}>
          {heatmapQuery.isLoading ? (
            <p style={{ margin: 0, fontSize: "14px", color: "var(--text-muted)" }}>Loading heatmap…</p>
          ) : buckets.length === 0 ? (
            <p style={{ margin: 0, fontSize: "14px", color: "var(--text-muted)" }}>
              No heatmap data yet for <code>{urlPath}</code> ({device}).
            </p>
          ) : type === "scroll" ? (
            <div style={{ width: "100%", height: "260px" }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={scrollData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                  <XAxis dataKey="depth" tick={{ fontSize: 11, fill: "var(--text-muted)" }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--text-muted)" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: "10px",
                      border: "1px solid var(--border)",
                      background: "var(--surface)",
                      color: "var(--text-primary)",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="sessions" name="Sessions" fill="#6f65ea" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : viewMode === "heatmap" ? (
            <HeatmapCanvas
              points={heatPoints}
              snapshotRef={snapshotRef}
              urlPath={urlPath}
              device={device}
            />
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: "var(--text-secondary)", paddingBottom: "8px", borderBottom: "1px solid var(--border)" }}>
                <span>Most clicked elements on <b>{urlPath}</b></span>
                <span><b>{totalClicks}</b> total {totalClicks === 1 ? "click" : "clicks"}</span>
              </div>
              <div style={{ display: "grid", gap: "12px" }}>
                {clickRows.map((row, i) => {
                  const ratio = row.clicks / maxClicks;
                  const share = totalClicks > 0 ? Math.round((row.clicks / totalClicks) * 100) : 0;
                  const color = heatColor(ratio);
                  return (
                    <div
                      key={`${row.raw}-${i}`}
                      title={row.raw}
                      style={{ display: "grid", gap: "6px", paddingBottom: "10px", borderBottom: "1px solid var(--border-soft)" }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px" }}>
                        <div style={{ minWidth: 0 }}>
                          <span style={{ fontSize: "13px", fontWeight: 700, color: "var(--text-primary)" }}>{row.label}</span>
                          {row.context && (
                            <span style={{ marginLeft: "8px", fontSize: "11px", color: "var(--text-muted)", padding: "2px 7px", borderRadius: "999px", background: "var(--surface-soft)" }}>
                              {row.context}
                            </span>
                          )}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0, fontSize: "12px" }}>
                          <span style={{ color: "var(--text-muted)" }}>{share}%</span>
                          <span style={{ color, fontWeight: 700 }}>
                            {row.clicks} {row.clicks === 1 ? "click" : "clicks"}
                          </span>
                        </div>
                      </div>
                      <div style={{ height: "7px", width: "100%", borderRadius: "999px", background: "var(--surface-soft)", overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${Math.max(4, Math.round(ratio * 100))}%`, borderRadius: "999px", background: color, transition: "width 200ms ease" }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
