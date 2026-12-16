import { icon } from "../components/icons";
import { dashboardShell } from "../components/layout";
import { installSdkCard } from "../components/project-cards";
import type { Project, User } from "../types";
import { escapeHtml } from "../utils/format";

export function projectDetails(project: Project | null, user: User): string {
  if (!project) {
    return dashboardShell(user, `<section class="dashboard-page"><div class="back-link"><a href="#/projects">← Back to projects</a></div><div class="not-found"><h1>Project not found</h1><p>This project is no longer available.</p><a class="button button-primary" href="#/projects">Back to projects</a></div></section>`, "projects");
  }
  const content = `<section class="dashboard-page detail-page"><div class="back-link"><a href="#/projects">← All projects</a><div class="project-action-buttons"><button class="button button-outline button-small" data-project-settings="${escapeHtml(project.id)}">${icon("settings")} Project settings</button><button class="button button-danger button-small" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete Project</button></div></div><div class="project-title"><span class="project-logo project-logo-large">${icon("globe")}</span><div><span class="eyebrow">PROJECT OVERVIEW</span><h1>${escapeHtml(project.name)}</h1><a href="${escapeHtml(project.url)}" target="_blank" rel="noreferrer">${escapeHtml(project.url)} ↗</a></div></div><div class="detail-grid"><article class="detail-card"><div class="detail-card-heading"><div><h2>Project details</h2><p>Basic information about your website.</p></div>${icon("settings")}</div><dl class="detail-list"><div><dt>Website name</dt><dd>${escapeHtml(project.name)}</dd></div><div><dt>Website URL</dt><dd>${escapeHtml(project.url)}</dd></div><div><dt>Industry</dt><dd>${escapeHtml(project.industry)}</dd></div><div><dt>Created</dt><dd>${new Date(project.createdAt).toLocaleDateString()}</dd></div><div><dt>Project key</dt><dd class="key-unavailable">Not available</dd></div></dl><div class="key-note">${icon("lock")} Project keys are encrypted at rest and retrievable by the authenticated owner.</div></article>${installSdkCard(project)}</div><section class="project-activity"><div><h2>Activity</h2><p>Session activity will appear here when available.</p></div><span class="empty-status">${icon("replay")} No session data yet</span></section></section>`;
  return dashboardShell(user, content, "projects");
}
