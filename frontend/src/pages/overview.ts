import { icon } from "../components/icons";
import { dashboardShell } from "../components/layout";
import { emptyProjects, projectRow } from "../components/project-cards";
import { projectService } from "../services";
import type { User } from "../types";
import { escapeHtml } from "../utils/format";

export async function dashboard(user: User): Promise<string> {
  const projects = await projectService.list();
  const recent = projects.slice(0, 4);
  const today = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date()).toUpperCase();
  const content = `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">${today}</div><h1 data-dashboard-greeting></h1><p>Here's what's happening with your projects today.</p></div><button class="button button-primary" data-create>${icon("plus")} Create project</button></div><div class="metric-grid"><article class="metric-card"><div class="metric-label">${icon("folder")} Total projects</div><strong>${projects.length}</strong><span>${projects.length === 0 ? "Create your first project to get started" : "Your active projects"}</span></article><article class="metric-card muted-metric"><div class="metric-label">${icon("replay")} Total sessions <span class="info-dot">i</span></div><strong>—</strong><span>No session data yet</span></article><article class="metric-card muted-metric"><div class="metric-label">${icon("analytics")} Total page views <span class="info-dot">i</span></div><strong>—</strong><span>No page-view data yet</span></article></div><section class="projects-panel"><div class="panel-heading"><div><h2>Recent projects</h2><p>Your websites, all in one place.</p></div>${projects.length ? `<button class="button button-outline button-small" data-create>${icon("plus")} Add project</button>` : ""}</div>${recent.length ? `<div class="project-list">${recent.map((project) => projectRow(project)).join("")}</div>${projects.length > 4 ? `<a class="view-all" href="#/projects">View all projects ${icon("arrow")}</a>` : ""}` : emptyProjects()}</section></section>`;
  return dashboardShell(user, content, "overview");
}

export async function projectsPage(user: User): Promise<string> {
  const projects = await projectService.list();
  const content = `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT MANAGEMENT</div><h1>Projects</h1><p>Manage the websites connected to your account.</p></div><button class="button button-primary" data-create>${icon("plus")} Create project</button></div><section class="projects-panel"><div class="panel-heading"><div><h2>All projects</h2><p>${projects.length} ${projects.length === 1 ? "website" : "websites"}</p></div></div>${projects.length ? `<div class="project-list">${projects.map((project) => projectRow(project)).join("")}</div>` : emptyProjects()}</section></section>`;
  return dashboardShell(user, content, "projects");
}

export function simpleAppPage(title: string, description: string, user: User, active: string): string {
  return dashboardShell(user, `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">BRIGHTCONE.AI</div><h1>${title}</h1><p>${description}</p></div></div><div class="coming-panel"><span class="coming-panel-icon">${icon(active === "settings" ? "settings" : "book")}</span><h2>${title} are coming soon</h2><p>This section is coming soon.</p>${active === "docs" ? `<a class="button button-primary" href="#/app">Back to overview ${icon("arrow")}</a>` : ""}</div></section>`, active);
}

export function serviceErrorPage(message: string): string {
  return `<main class="auth-page"><section class="auth-main"><div class="auth-box"><span class="eyebrow">BRIGHTCONE.AI</span><h1>Unable to load this page</h1><p>${escapeHtml(message)}</p><button class="button button-primary" type="button" data-retry>Try again</button><a class="auth-back" href="#/">Return home</a></div></section></main>`;
}
