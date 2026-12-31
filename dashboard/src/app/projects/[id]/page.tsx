"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/app-shell";
import { replayApi } from "@/lib/api";

export default function ProjectOverviewPage() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);
  const validId = Number.isInteger(projectId) && projectId > 0;

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [appliedRange, setAppliedRange] = useState<{ from?: string; to?: string }>({});

  const projectQuery = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => replayApi.getProject(projectId).then((r) => r.project),
    enabled: validId,
  });

  const dashboardQuery = useQuery({
    queryKey: ["dashboard", projectId, appliedRange.from ?? "", appliedRange.to ?? ""],
    queryFn: () => replayApi.getDashboard(projectId, appliedRange.from, appliedRange.to),
    enabled: validId,
  });

  const data = dashboardQuery.data;
  const error = dashboardQuery.error ?? projectQuery.error;
  const chartData = (data?.trends ?? []).map((t) => ({
    date: t.date.slice(5),
    sessions: Number(t.sessions),
    views: Number(t.views),
  }));

  return (
    <AppShell projectId={projectId} projectName={projectQuery.data?.name} activeTab="overview">
      <div style={{ display: "grid", gap: "24px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", justifyContent: "space-between", gap: "16px" }}>
          <div>
            <h1 style={{ margin: 0, font: '800 28px/1.2 "Manrope", sans-serif', letterSpacing: "-0.7px" }}>
              Overview
            </h1>
            <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-secondary)" }}>
              Powered by ClickHouse <code>daily_page_stats_mv</code> + Redis 60s cache
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "end" }}>
            <div style={{ display: "flex", gap: "4px", paddingBottom: "2px" }}>
              {([
                { label: "7D", days: 7 },
                { label: "30D", days: 30 },
                { label: "All", days: 0 },
              ] as const).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    if (preset.days === 0) {
                      setFrom("");
                      setTo("");
                      setAppliedRange({});
                      return;
                    }
                    const end = new Date();
                    const start = new Date();
                    start.setDate(end.getDate() - preset.days + 1);
                    const fmt = (d: Date) => d.toISOString().slice(0, 10);
                    const nextFrom = fmt(start);
                    const nextTo = fmt(end);
                    setFrom(nextFrom);
                    setTo(nextTo);
                    setAppliedRange({ from: nextFrom, to: nextTo });
                  }}
                  style={{
                    padding: "6px 10px",
                    borderRadius: "8px",
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    color: "var(--text-secondary)",
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <label style={{ display: "grid", gap: "4px", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)" }}>
              From
              <input
                type="date"
                aria-label="From date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                style={{ padding: "7px 10px", borderRadius: "8px", border: "1px solid var(--border)", background: "var(--field-bg)", color: "var(--field-text)", fontSize: "13px" }}
              />
            </label>
            <label style={{ display: "grid", gap: "4px", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)" }}>
              To
              <input
                type="date"
                aria-label="To date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                style={{ padding: "7px 10px", borderRadius: "8px", border: "1px solid var(--border)", background: "var(--field-bg)", color: "var(--field-text)", fontSize: "13px" }}
              />
            </label>
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => setAppliedRange({ from: from || undefined, to: to || undefined })}
            >
              Apply
            </button>
          </div>
        </div>

        {error && (
          <div className="form-message error" role="alert">
            {error instanceof Error ? error.message : "Failed to load dashboard"}
          </div>
        )}

        {dashboardQuery.isLoading && !data && (
          <p style={{ fontSize: "14px", color: "var(--text-muted)" }}>Loading analytics…</p>
        )}

        {data && (
          <>
            <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "14px" }}>
              {[
                ["Sessions", data.kpis.total_sessions ?? 0],
                ["Page Views", data.kpis.total_page_views ?? 0],
                ["Rage Clicks", data.kpis.total_rage_clicks ?? 0],
                ["Dead Clicks", data.kpis.total_dead_clicks ?? 0],
                ["Avg Scroll", `${data.kpis.avg_scroll_depth ?? 0}%`],
              ].map(([label, val]) => (
                <div
                  key={String(label)}
                  style={{ padding: "18px 20px", borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)" }}
                >
                  <p style={{ margin: 0, fontSize: "12px", fontWeight: 600, color: "var(--text-secondary)" }}>{label}</p>
                  <p style={{ margin: "8px 0 0", font: '800 28px/1 "Manrope", sans-serif', letterSpacing: "-0.8px" }}>{val}</p>
                </div>
              ))}
            </section>

            <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "18px" }}>
              <div style={{ padding: "22px", borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)" }}>
                <h2 style={{ margin: "0 0 18px", font: '700 16px "Manrope", sans-serif' }}>Daily Session &amp; View Trend</h2>
                {chartData.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>No session trend data yet for this range.</p>
                ) : (
                  <div style={{ width: "100%", height: "230px" }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData} margin={{ top: 6, right: 12, left: -12, bottom: 0 }}>
                        <defs>
                          <linearGradient id="rpSessionsGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#6f65ea" stopOpacity={0.28} />
                            <stop offset="95%" stopColor="#6f65ea" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="rpViewsGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#4eaa90" stopOpacity={0.2} />
                            <stop offset="95%" stopColor="#4eaa90" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                        <XAxis dataKey="date" tick={{ fontSize: 11, fill: "var(--text-muted)" }} axisLine={false} tickLine={false} />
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
                        <Area type="monotone" dataKey="views" name="Page Views" stroke="#4eaa90" strokeWidth={2} fill="url(#rpViewsGrad)" />
                        <Area type="monotone" dataKey="sessions" name="Sessions" stroke="#6f65ea" strokeWidth={2.5} fill="url(#rpSessionsGrad)" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div style={{ padding: "22px", borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)" }}>
                <h2 style={{ margin: "0 0 14px", font: '700 16px "Manrope", sans-serif' }}>Top Pages</h2>
                {data.top_pages.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>No page views recorded yet.</p>
                ) : (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                    {data.top_pages.map((p) => (
                      <li
                        key={p.url_path}
                        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--border-soft)", fontSize: "13px" }}
                      >
                        <span style={{ fontFamily: "monospace", fontSize: "12px", maxWidth: "60%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {p.url_path || "/"}
                        </span>
                        <span style={{ color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                          {p.views} views · {p.sessions} sess
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
