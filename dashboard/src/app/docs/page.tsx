"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Icon } from "@/components/icons";
import { replayApi, type Project } from "@/lib/api";
import { buildInstallSnippet } from "@/lib/install";

export default function DocsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    replayApi.listProjects().then((r) => setProjects(r.projects)).catch(() => {});
  }, []);

  const sampleKey = projects[0]?.project_key ?? "bc_live_YOUR_PROJECT_KEY";
  const snippet = buildInstallSnippet(sampleKey);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <AppShell activeTab="docs" breadcrumbLabel="Documentation">
      <div className="page-heading">
        <div>
          <span className="eyebrow">DOCUMENTATION</span>
          <h1>Quick Integration Guide</h1>
          <p>Install the lightweight Replay SDK and start capturing sessions in minutes.</p>
        </div>
      </div>

      <section className="detail-card">
        <div className="detail-card-heading">
          <div>
            <h2>1. Add the script tag</h2>
            <p>Paste this inside your website&apos;s <code>&lt;head&gt;</code> element.</p>
          </div>
          <button
            type="button"
            className="button button-quiet button-small"
            style={{ border: "1px solid var(--border)", color: "var(--text-primary)" }}
            onClick={() => void handleCopy()}
          >
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "Copied!" : "Copy code"}
          </button>
        </div>
        <div className="sdk-placeholder">
          <div className="sdk-code-head"><span /><span /><span /><small>HTML</small></div>
          <code style={{ whiteSpace: "pre" }}>{snippet}</code>
        </div>
      </section>

      <div className="detail-grid">
        <section className="detail-card">
          <div className="detail-card-heading">
            <div>
              <h2>2. Allow your origin</h2>
              <p>Only requests from configured origins are accepted.</p>
            </div>
          </div>
          <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "12px" }}>
            Open any project&apos;s <b>Settings</b> page to configure <code>allowed_origins</code>, sampling rate, masking mode, CSS mask/block selectors, PHI mode, and retention days.
          </p>
          {projects[0] && (
            <Link href={`/projects/${projects[0].id}/settings`} className="text-link">
              Open {projects[0].name} settings →
            </Link>
          )}
        </section>

        <section className="detail-card">
          <div className="detail-card-heading">
            <div>
              <h2>3. Pipeline architecture</h2>
              <p>How every event flows end to end.</p>
            </div>
          </div>
          <dl className="detail-list">
            <div><dt>Ingest</dt><dd>POST /v1/ingest (gzip)</dd></div>
            <div><dt>Tab close</dt><dd>POST /v1/beacon</dd></div>
            <div><dt>Remote config</dt><dd>GET /v1/config/&#123;key&#125;</dd></div>
            <div><dt>Storage</dt><dd>S3 + ClickHouse + Postgres + Redis</dd></div>
          </dl>
        </section>
      </div>
    </AppShell>
  );
}
