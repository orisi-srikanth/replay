import type { Project, User } from "../types";
import { escapeHtml } from "../utils/format";
import { brand, themeToggle } from "./brand";
import { icon } from "./icons";

export function closeSidebar(): void {
  document.querySelector(".sidebar")?.classList.remove("sidebar-open");
  document.querySelector(".mobile-sidebar-overlay")?.classList.remove("visible");
}

export function dashboardShell(user: User, content: string, active: string): string {
  const initial = escapeHtml(user.name.charAt(0).toUpperCase() || "A");
  const pageName = active[0].toUpperCase() + active.slice(1);
  return `<div class="app-shell"><aside class="sidebar" id="sidebar"><div class="sidebar-brand">${brand()}</div><nav class="side-nav"><a class="${active === "overview" ? "active" : ""}" href="#/app">${icon("grid")}<span>Overview</span></a><a class="${active === "projects" ? "active" : ""}" href="#/projects">${icon("folder")}<span>Projects</span></a></nav><div class="side-label">PREFERENCES</div><nav class="side-nav"><a class="${active === "settings" ? "active" : ""}" href="#/settings">${icon("settings")}<span>Settings</span></a><a href="#/docs">${icon("book")}<span>Documentation</span>${icon("arrow", "side-external")}</a></nav><div class="sidebar-bottom"><div class="help-card"><span class="help-icon">✦</span><b>Need a hand?</b><p>We're here to help you get started.</p><a href="#/docs">Visit documentation ${icon("arrow")}</a></div><button class="user-menu" data-logout><span class="user-avatar">${initial}</span><span><b>${escapeHtml(user.name)}</b><small>${escapeHtml(user.email)}</small></span>${icon("logout", "logout-icon")}</button></div></aside><div class="mobile-sidebar-overlay" data-close-menu></div><main class="app-content"><header class="app-topbar"><button class="icon-button mobile-side-menu" data-side-menu aria-label="Open menu">${icon("menu")}</button><div class="breadcrumbs"><b>${pageName}</b></div><div class="topbar-right">${themeToggle()}<span class="topbar-avatar">${initial}</span></div></header>${content}</main></div>`;
}

export function projectDashboardShell(
  user: User,
  project: Project,
  active: "dashboard" | "recordings" | "settings",
  content: string,
): string {
  const initial = escapeHtml(user.name.charAt(0).toUpperCase() || "A");
  const projectBase = `/projects/${encodeURIComponent(project.id)}`;
  const nav = [
    ["dashboard", "Overview", "grid", `${projectBase}/dashboard`],
    ["recordings", "Recordings", "replay", `${projectBase}/recordings`],
    ["settings", "Settings", "settings", `${projectBase}/settings`],
  ] as const;
  const activeTitle = nav.find(([key]) => key === active)?.[1] ?? "Overview";
  return `<div class="app-shell project-app-shell"><aside class="sidebar project-sidebar" id="sidebar"><div class="sidebar-brand">${brand()}</div><a class="project-sidebar-back" href="#/projects">← All projects</a><div class="project-sidebar-name"><span class="project-logo">${icon("globe")}</span><span>${escapeHtml(project.name)}</span></div><nav class="side-nav project-side-nav" aria-label="Project navigation">${nav.map(([key, title, symbol, path]) => `<a class="${active === key ? "active" : ""}" href="#${path}">${icon(symbol)}<span>${title}</span></a>`).join("")}</nav><div class="sidebar-bottom"><button class="user-menu" data-logout><span class="user-avatar">${initial}</span><span><b>${escapeHtml(user.name)}</b><small>${escapeHtml(user.email)}</small></span>${icon("logout", "logout-icon")}</button></div></aside><div class="mobile-sidebar-overlay" data-close-menu></div><main class="app-content"><header class="app-topbar"><button class="icon-button mobile-side-menu" data-side-menu aria-label="Open menu">${icon("menu")}</button><div class="breadcrumbs"><a href="#/projects">${escapeHtml(project.name)}</a><span> / </span><b>${activeTitle}</b></div><div class="topbar-right">${themeToggle()}<span class="topbar-avatar">${initial}</span></div></header>${content}</main></div>`;
}
