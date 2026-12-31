"use client";

import { useEffect, useState, type FormEvent } from "react";
import { replayApi, type Project } from "@/lib/api";
import { buildInstallSnippet } from "@/lib/install";
import { Icon } from "./icons";

const INDUSTRIES = [
  "Technology",
  "Healthcare",
  "Manufacturing",
  "Finance",
  "E-commerce",
] as const;

const SNIPPET_TTL_SECONDS = 15;

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
}

export function CreateProjectModal({ open, onClose, onCreated }: CreateProjectModalProps) {
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState<string>("Technology");
  const [origins, setOrigins] = useState("http://localhost:3000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Project | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(SNIPPET_TTL_SECONDS);
  const [copied, setCopied] = useState(false);

  const handleClose = () => {
    setCreated(null);
    setCopied(false);
    setError(null);
    setSecondsLeft(SNIPPET_TTL_SECONDS);
    onClose();
  };

  useEffect(() => {
    if (!open || !created) return;
    setSecondsLeft(SNIPPET_TTL_SECONDS);
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [open, created]);

  useEffect(() => {
    if (open && created && secondsLeft === 0) {
      handleClose();
    }
  }, [open, created, secondsLeft]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Please enter a project name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const allowedOrigins = origins.split(",").map((s) => s.trim()).filter(Boolean);
      const res = await replayApi.createProject(name.trim(), allowedOrigins, industry);
      setName("");
      setIndustry("Technology");
      setOrigins("http://localhost:3000");
      setCopied(false);
      setCreated(res.project);
      onCreated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project.");
    } finally {
      setBusy(false);
    }
  };

  const snippet = created ? buildInstallSnippet(created.project_key) : "";

  const handleCopyAndClose = async () => {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => {
        handleClose();
      }, 450);
    } catch {
      setError("Could not copy automatically. Please select and copy manually.");
    }
  };

  // Step 2: 15-second install snippet popup after creating project
  if (created) {
    return (
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="project-ready-title" onClick={handleClose}>
        <div className="project-modal" style={{ width: "min(620px, 100%)" }} onClick={(e) => e.stopPropagation()}>
          <button type="button" className="icon-button modal-close" aria-label="Close modal" onClick={handleClose}>×</button>
          <div className="modal-icon"><Icon name="check" /></div>
          <span className="eyebrow">PROJECT CREATED · CLOSING IN {secondsLeft}S</span>
          <h2 id="project-ready-title">{created.name}</h2>
          <p className="modal-intro">
            {created.industry ? `${created.industry} · ` : ""}Copy this snippet and paste it inside your website&apos;s <code>&lt;head&gt;</code> tag.
          </p>

          <div className="sdk-placeholder" style={{ marginTop: "16px" }}>
            <div className="sdk-code-head"><span /><span /><span /><small>Install Snippet</small></div>
            <code style={{ whiteSpace: "pre", overflowX: "auto" }}>{snippet}</code>
          </div>

          {error && <div className="form-message error" role="alert">{error}</div>}

          <div className="modal-actions">
            <button type="button" className="button button-quiet" onClick={handleClose}>
              Cancel
            </button>
            <button type="button" className="button button-primary" onClick={() => void handleCopyAndClose()}>
              <Icon name={copied ? "check" : "copy"} />
              {copied ? "Copied!" : "Copy code"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Step 1: Create project form
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="create-project-title" onClick={handleClose}>
      <div className="project-modal" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="icon-button modal-close" aria-label="Close modal" onClick={handleClose}>×</button>
        <div className="modal-icon"><Icon name="globe" /></div>
        <span className="eyebrow">NEW PROJECT</span>
        <h2 id="create-project-title">Add your website</h2>
        <p className="modal-intro">Generate a project key and connect your site in seconds.</p>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <label className="field-label" htmlFor="project-name">Project name</label>
          <input
            id="project-name"
            className="text-input"
            placeholder="My SaaS App"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />

          <label className="field-label" htmlFor="project-industry">Industry</label>
          <select
            id="project-industry"
            className="text-input select-input"
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
          >
            {INDUSTRIES.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </select>

          <label className="field-label" htmlFor="allowed-origins">Allowed origins (comma separated)</label>
          <input
            id="allowed-origins"
            className="text-input"
            placeholder="https://app.example.com, http://localhost:3000"
            value={origins}
            onChange={(e) => setOrigins(e.target.value)}
          />

          <div className="modal-preview-note">
            <Icon name="shield" />
            <span>Only requests from your allowed origins are accepted by the collector.</span>
          </div>

          {error && <div className="form-message error" role="alert">{error}</div>}

          <div className="modal-actions">
            <button type="button" className="button button-quiet" onClick={handleClose}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy ? "Creating…" : "Create project"} <Icon name="arrow" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
