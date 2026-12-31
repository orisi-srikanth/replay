"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { replayApi, type Project } from "@/lib/api";

export default function ErrorsPage() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);
  const [project, setProject] = useState<Project | null>(null);
  const [errors, setErrors] = useState<Array<{
    message: string;
    occurrences: number;
    affected_sessions: number;
    first_seen: string;
    last_seen: string;
    sample_url: string;
  }>>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!Number.isInteger(projectId) || projectId <= 0) return;
    Promise.all([
      replayApi.getProject(projectId),
      replayApi.getErrors(projectId),
    ])
      .then(([projRes, errRes]) => {
        setProject(projRes.project);
        setErrors(errRes.errors);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load errors"));
  }, [projectId]);

  return (
    <AppShell projectId={projectId} projectName={project?.name} activeTab="errors">
      <div style={{ display: "grid", gap: "20px" }}>
        <div>
          <h1 style={{ margin: 0, font: '800 28px/1.2 "Manrope", sans-serif', letterSpacing: "-0.7px" }}>Grouped JS Errors</h1>
          <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-secondary)" }}>
            Aggregated from ClickHouse <code>events</code> (<code>error</code> &amp; <code>error_click</code>)
          </p>
        </div>

        {error && (
          <div style={{ padding: "12px 16px", borderRadius: "10px", border: "1px solid #efc6cc", background: "#fff5f6", color: "#8d1d32", fontSize: "14px" }}>
            {error}
          </div>
        )}

        <div style={{ borderRadius: "14px", border: "1px solid var(--border)", background: "var(--surface)", overflowX: "auto" }}>
          {errors.length === 0 ? (
            <p style={{ margin: 0, padding: "28px", fontSize: "14px", color: "var(--text-muted)" }}>No JS errors recorded yet.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "13px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", fontSize: "12px" }}>
                  <th style={{ padding: "12px 16px" }}>Error Message</th>
                  <th style={{ padding: "12px 16px" }}>Affected Sessions</th>
                  <th style={{ padding: "12px 16px" }}>Occurrences</th>
                  <th style={{ padding: "12px 16px" }}>Sample URL</th>
                </tr>
              </thead>
              <tbody>
                {errors.map((e, i) => (
                  <tr key={i} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                    <td style={{ padding: "12px 16px", fontFamily: "monospace", fontSize: "12px", color: "#b4233d" }}>
                      {e.message || "(no message)"}
                    </td>
                    <td style={{ padding: "12px 16px" }}>{e.affected_sessions}</td>
                    <td style={{ padding: "12px 16px" }}>{e.occurrences}</td>
                    <td style={{ padding: "12px 16px", fontFamily: "monospace", fontSize: "12px", color: "var(--text-secondary)", maxWidth: "280px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {e.sample_url || "/"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </AppShell>
  );
}
