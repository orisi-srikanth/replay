"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { CreateProjectModal } from "@/components/create-project-modal";
import { DeleteProjectModal } from "@/components/delete-project-modal";
import { Icon } from "@/components/icons";
import { replayApi, type Me, type Project } from "@/lib/api";

export default function ProjectsPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const [meRes, projRes] = await Promise.all([
        replayApi.getMe(),
        replayApi.listProjects(),
      ]);
      setMe(meRes.me);
      setProjects(projRes.projects);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load projects");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const canManage = me?.role === "admin" || me?.role === "owner";
  const isOwner = me?.role === "owner";

  return (
    <AppShell activeTab="projects" breadcrumbLabel="Projects">
      <div className="page-heading">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Projects</h1>
          <p>Manage all websites connected to {me?.org_name ?? "your organization"}.</p>
        </div>
        {canManage && (
          <button type="button" className="button button-primary" onClick={() => setModalOpen(true)}>
            <Icon name="plus" /> Create project
          </button>
        )}
      </div>

      {error && <div className="form-message error" role="alert">{error}</div>}

      <section className="projects-panel">
        <div className="panel-heading">
          <div>
            <h2>All projects ({projects.length})</h2>
            <p>Click any project to inspect sessions, heatmaps, errors, and recording rules.</p>
          </div>
        </div>

        {projects.length === 0 ? (
          <div className="empty-projects">
            <div className="empty-illustration">
              <span className="empty-orbit" />
              <span className="empty-orbit empty-orbit-two" />
              <span className="empty-center"><Icon name="globe" /></span>
            </div>
            <h3>No projects yet</h3>
            <p>Create your first project to generate a project key and connect your website.</p>
          </div>
        ) : (
          <div className="project-list">
            {projects.map((p) => (
              <div key={p.id} className="project-row">
                <span className="project-logo"><Icon name="globe" /></span>
                <div className="project-info">
                  <b>{p.name}</b>
                  <small>{p.allowed_origins?.[0] || p.project_key}</small>
                </div>
                <span className="industry-chip">{p.industry || (p.enabled ? "Active" : "Paused")}</span>
                <span className="project-created">{p.masking_mode} · {p.sample_rate}%</span>
                <Link
                  href={`/projects/${p.id}`}
                  className="button button-quiet button-small"
                  style={{ border: "1px solid var(--border)", color: "var(--text-primary)", minHeight: "34px" }}
                >
                  View Dashboard <Icon name="arrow" />
                </Link>
                {isOwner && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Delete ${p.name}`}
                    title={`Delete ${p.name}`}
                    style={{ color: "#a52c40" }}
                    onClick={() => setDeleteTarget(p)}
                  >
                    <Icon name="trash" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <CreateProjectModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={() => void load()}
      />
      <DeleteProjectModal
        project={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => void load()}
      />
    </AppShell>
  );
}
