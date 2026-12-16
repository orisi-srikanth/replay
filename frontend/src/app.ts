import { authService, projectService, serviceMode } from "./services";
import type { Project, User } from "./types";
import { API_BASE_URL } from "./api";
import { createInstallSnippet, type InstallFramework } from "./install";
import { startDashboardGreeting } from "./greeting";
import { currentTheme, initializeTheme, toggleTheme } from "./theme";
import { Replayer, type eventWithTime } from "rrweb";
import type {
  ProjectAnalytics,
  MetadataBreakdown,
  RecordedEvent,
  SessionDetail,
  SessionSummary,
} from "./types";
import "./styles.css";

const SDK_BUNDLE_URL = import.meta.env.VITE_SDK_BUNDLE_URL?.trim() ?? "";

const root: HTMLDivElement = (() => {
  const element = document.querySelector<HTMLDivElement>("#app");
  if (!element) throw new Error("Application root is missing.");
  return element;
})();
initializeTheme();

const iconPaths: Record<string, string> = {
  replay: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  heat: '<path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  analytics: '<path d="M4 19V5m0 14h17"/><path d="m7 15 4-5 4 3 6-7"/>',
  rage: '<path d="M12 3v5m0 8v5M3 12h5m8 0h5"/><circle cx="12" cy="12" r="8"/>',
  dead: '<path d="M5 5l14 14M19 5 5 19"/><circle cx="12" cy="12" r="9"/>',
  error: '<path d="M12 9v4m0 4h.01"/><path d="M10 3h4l8 15H2z"/>',
  insights: '<path d="M9 18h6m-5 4h4"/><path d="M8 14a7 7 0 1 1 8 0c-.8.6-1 1.2-1 2H9c0-.8-.2-1.4-1-2z"/>',
  shield: '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/>',
  arrow: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  grid: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.5.9l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.5-.9l-1.7.7-1.4-2.4L7.7 15a8 8 0 0 1 0-1.8l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.5-.9l.3-1.8H14l.3 1.8a8 8 0 0 1 1.5.9l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1 0 1.8z"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z"/><path d="M4 16h16M8 7h8"/>',
  logout: '<path d="M10 17l5-5-5-5m5 5H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.9 12.1 8.6-8.6 2 2-2 2 2 2-3 3-2-2-2 2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  moon: '<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2m-11 0 1 14h12l1-14M10 11v5m4-5v5"/>',
  click: '<path d="m7 3 12 11-6 1-3 6z"/><path d="m13 15 4 5"/>',
  scroll: '<path d="M12 3v18m-6-6 6 6 6-6M6 9l6-6 6 6"/>',
};

function icon(name: string, extraClass = ""): string {
  return `<svg class="icon ${extraClass}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] ?? iconPaths.grid}</svg>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return replacements[character] ?? character;
  });
}

function route(): string {
  return location.hash.replace(/^#/, "") || "/";
}

function navigate(path: string): void {
  location.hash = path;
}

function authReturnTo(): string {
  const search = route().split("?").slice(1).join("?");
  const destination = new URLSearchParams(search).get("returnTo");
  if (!destination || destination.includes("?") || destination.includes("#")) return "/app";
  if (["/app", "/projects", "/settings", "/docs"].includes(destination)) {
    return destination;
  }
  if (/^\/projects\/[^/]+(?:\/(?:dashboard|recordings|settings|sessions\/[^/]+))?$/.test(destination)) {
    return destination;
  }
  return "/app";
}

function authSwitchHref(target: "/signin" | "/signup"): string {
  const search = route().split("?").slice(1).join("?");
  const params = new URLSearchParams(search);
  return params.has("returnTo")
    ? `#${target}?returnTo=${encodeURIComponent(authReturnTo())}`
    : `#${target}`;
}

function brand(light = false): string {
  return `<a class="brand${light ? " brand-light" : ""}" href="#/" aria-label="Brightcone.ai Replay home"><span class="brand-mark"><span></span><span></span><span></span></span><span><span class="brand-name">brightcone<span class="brand-dot">.</span>ai</span><span class="brand-divider">  <span class="brand-divider-line">|</span>  </span><span class="brand-product">Replay</span></span></a>`;
}

function themeToggle(): string {
  const isDark = currentTheme() === "dark";
  const targetTheme = isDark ? "light" : "dark";
  return `<button class="icon-button theme-toggle" type="button" data-theme-toggle aria-label="Switch to ${targetTheme} mode" title="Switch to ${targetTheme} mode" aria-pressed="${isDark}">${icon(isDark ? "sun" : "moon")}</button>`;
}

function landing(): string {
  const features = [
    ["replay", "Session replay", "Watch real journeys unfold and see every interaction in context."],
    ["heat", "Heatmaps", "Reveal where visitors click, scroll, and focus their attention."],
    ["analytics", "Behaviour analytics", "Turn patterns across sessions into a clearer product picture."],
    ["rage", "Rage click detection", "Spot moments of frustration before they become lost customers."],
    ["dead", "Dead click detection", "Find elements visitors expect to work—but don't."],
    ["error", "Error monitoring", "Connect technical errors to the experiences they disrupt."],
    ["insights", "Session insights", "Surface meaningful moments without combing through every replay."],
    ["shield", "Privacy-first recording", "Build understanding with thoughtful masking and privacy controls."],
  ];
  return `<main class="landing">
    <nav class="site-nav wrap">${brand()}<button class="mobile-menu icon-button" data-menu aria-label="Toggle navigation">${icon("menu")}</button><div class="nav-links" id="nav-links"><a href="#features">Product</a><a href="#features">Features</a><a href="#how">Documentation</a></div><div class="nav-actions">${themeToggle()}<a class="nav-signin" href="#/signin">Sign in</a><a class="button button-dark button-small" href="#/signup">Get started ${icon("arrow")}</a></div></nav>
    <section class="hero wrap"><div class="hero-copy"><div class="eyebrow"><span class="pulse-dot"></span> A clearer view of your product</div><h1>Understand every interaction.<br><span>Improve every experience.</span></h1><p class="hero-description">Replay user sessions, discover friction points and understand how visitors interact with your website — all through one lightweight integration.</p><div class="hero-actions"><a class="button button-primary" href="#/signup">Get started free ${icon("arrow")}</a><a class="button button-quiet" href="#features">Explore features <span class="play-icon">↓</span></a></div><div class="hero-note">${icon("shield")} Privacy-conscious by design <span class="note-divider"></span> Built for product teams</div></div>
    <div class="hero-visual" aria-label="Illustrative Brightcone analytics dashboard preview"><div class="visual-glow"></div><div class="dashboard-preview"><div class="preview-top"><div class="preview-brand">${brand()}</div><span class="live-pill"><i></i> Product preview</span></div><div class="preview-heading"><div><small>ILLUSTRATIVE DASHBOARD</small><h3>Good morning, Alex <span>✦</span></h3></div><span class="avatar">A</span></div><div class="preview-stats"><div><span>Sessions</span><strong>12,486</strong><small class="stat-positive">↗ 18.6%</small></div><div><span>Avg. duration</span><strong>2m 48s</strong><small class="stat-positive">↗ 4.2%</small></div></div><div class="chart-card"><div class="chart-title"><strong>Session activity</strong><span>Last 7 days⌄</span></div><div class="chart-grid"><span>4k</span><span>3k</span><span>2k</span><span>1k</span><svg viewBox="0 0 420 125" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#7b73f4" stop-opacity=".25"/><stop offset="1" stop-color="#7b73f4" stop-opacity="0"/></linearGradient></defs><path d="M0 94 C28 91 35 65 65 73 S96 94 120 62 S163 69 190 44 S225 68 252 54 S280 60 308 31 S340 44 365 22 S393 34 420 8 V125 H0Z" fill="url(#chartFill)"/><path d="M0 94 C28 91 35 65 65 73 S96 94 120 62 S163 69 190 44 S225 68 252 54 S280 60 308 31 S340 44 365 22 S393 34 420 8" fill="none" stroke="#766df1" stroke-width="2.5"/></svg></div><div class="chart-days"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div></div><div class="preview-bottom"><div><span class="mini-icon">${icon("replay")}</span><span><b>Replay with context</b><small>See the whole story</small></span></div><div class="mini-avatars"><i>J</i><i>M</i><i>+</i></div></div></div><div class="floating-chip chip-one">${icon("rage")} <span><b>Rage clicks</b><small>3.2% of sessions</small></span><strong>↓ 12%</strong></div><div class="floating-chip chip-two">${icon("shield")} <span><b>Privacy protected</b><small>Data stays yours</small></span></div></div></section>
    <section class="trust-strip wrap"><p>BUILT FOR TEAMS WHO CARE ABOUT THE DETAILS</p><div class="trust-items"><span>✳ Product teams</span><span>⌘ Engineering</span><span>◈ Design</span><span>↗ Growth</span></div></section>
    <section class="section features-section" id="features"><div class="wrap"><div class="section-heading"><span class="eyebrow">SEE THE FULL PICTURE</span><h2>Every signal, one clearer story.</h2><p>The tools to understand what people do—and what they need next.</p></div><div class="feature-grid">${features.map(([symbol, title, description], index) => `<article class="feature-card"><div class="feature-icon feature-tone-${index % 4}">${icon(symbol)}</div><h3>${title}</h3><p>${description}</p><a href="#/signup" aria-label="Learn about ${title}">${icon("arrow")}</a></article>`).join("")}</div></div></section>
    <section class="section how-section" id="how"><div class="wrap how-layout"><div class="how-copy"><span class="eyebrow">SIMPLE BY DESIGN</span><h2>From first visit to<br>meaningful insight.</h2><p>Get a useful view of your customer experience without a complicated setup or a mountain of dashboards.</p><a class="text-link" href="#/signup">Get started in minutes ${icon("arrow")}</a></div><div class="steps"><article><div class="step-number">01</div><div><h3>Add your website</h3><p>Create a project and tell us a little about what you're building.</p></div></article><article><div class="step-number">02</div><div><h3>Connect your app</h3><p>Install the lightweight integration when you're ready to start learning.</p></div></article><article><div class="step-number">03</div><div><h3>See the experience</h3><p>Explore sessions, uncover friction, and make improvements with confidence.</p></div></article></div></div></section>
    <section class="section why-section"><div class="wrap why-card"><div class="why-copy"><span class="eyebrow">WHY BRIGHTCONE</span><h2>Less guessing.<br><span>More understanding.</span></h2><p>Bring product, design, and engineering closer to the real customer experience. Brightcone makes the invisible moments visible.</p><a class="button button-white" href="#/signup">Explore Brightcone ${icon("arrow")}</a></div><div class="why-orbit"><div class="orbit-ring ring-a"></div><div class="orbit-ring ring-b"></div><div class="orbit-center"><span class="brand-mark"><span></span><span></span><span></span></span></div><span class="orbit-node node-a">${icon("replay")}</span><span class="orbit-node node-b">${icon("analytics")}</span><span class="orbit-node node-c">${icon("heat")}</span><span class="orbit-node node-d">${icon("shield")}</span></div></div></section>
    <section class="section security-section"><div class="wrap security-layout"><div class="security-icon">${icon("shield")}</div><div><span class="eyebrow">PRIVACY & SECURITY</span><h2>Respect for people.<br>Clarity for your team.</h2><p>Privacy shouldn't be an afterthought. Thoughtful controls help you understand user experiences while keeping sensitive information protected.</p><div class="security-points"><span>${icon("check")} Privacy-conscious controls</span><span>${icon("check")} Input masking by default</span><span>${icon("check")} Built with care</span></div></div><div class="security-card"><div class="secure-mark">${icon("lock")}</div><b>Your users, respected.</b><p>Visibility into experiences doesn't mean compromising on privacy.</p><div class="secure-line"><span></span></div><small>PRIVACY-FIRST APPROACH</small></div></div></section>
    <section class="section cta-section"><div class="wrap cta-card"><div class="cta-orb"></div><span class="eyebrow">YOUR NEXT INSIGHT IS CLOSER</span><h2>Make every experience<br>feel a little more human.</h2><p>Start seeing your product through your customers' eyes.</p><a class="button button-white" href="#/signup">Get started free ${icon("arrow")}</a></div></section>
    <footer class="site-footer"><div class="wrap footer-main">${brand()}<p>Understand the moments that matter.</p><div class="footer-links"><a href="#features">Product</a><a href="#features">Features</a><a href="#how">Documentation</a><a href="#/signin">Sign in</a></div></div><div class="wrap footer-bottom"><span>© 2025 Brightcone.ai. Built for better experiences.</span><span>Thoughtful insights. Respectful by design.</span></div></footer>
  </main>`;
}

function authPage(mode: "signin" | "signup"): string {
  const signup = mode === "signup";
  return `<main class="auth-page"><div class="auth-art"><div class="auth-art-glow"></div>${brand(true)}<div class="auth-art-content"><div class="auth-quote-mark">“</div><h2>See your product<br>through their eyes.</h2><p>Understand the moments that shape every customer experience.</p><div class="auth-art-bottom"><div class="auth-dots"><i></i><i></i><i></i></div><span>Brightcone.ai Replay</span></div></div></div><section class="auth-main"><a class="auth-back" href="#/">← Back to home</a><div class="auth-box"><div class="auth-mobile-brand">${brand()}</div><div class="auth-heading"><span class="eyebrow">${signup ? "START YOUR JOURNEY" : "WELCOME BACK"}</span><h1>${signup ? "Create your account" : "Sign in to Brightcone"}</h1><p>${signup ? "Get a clearer view of your customer experience." : "Your next insight is just around the corner."}</p></div><form id="auth-form" novalidate data-mode="${mode}">${signup ? `<label class="field-label" for="full-name">Full name</label><input class="text-input" id="full-name" name="name" autocomplete="name" placeholder="Alex Morgan" required minlength="2" />` : ""}<label class="field-label" for="email">Work email</label><input class="text-input" id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" required /><label class="field-label" for="password">Password</label><div class="password-wrap"><input class="text-input" id="password" name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" placeholder="${signup ? "At least 8 characters" : "Enter your password"}" required minlength="${signup ? "8" : "1"}" /><button class="password-toggle" type="button" data-toggle="password" aria-label="Show password">${icon("eye")}</button></div>${signup ? `<label class="field-label" for="confirm-password">Confirm password</label><div class="password-wrap"><input class="text-input" id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" placeholder="Re-enter your password" required minlength="8" /><button class="password-toggle" type="button" data-toggle="confirm-password" aria-label="Show confirm password">${icon("eye")}</button></div><label class="check-row terms-row"><input type="checkbox" name="terms" required /><span>I agree to the <a href="#terms" data-static-link>Terms of Service</a> and <a href="#privacy" data-static-link>Privacy Policy</a>.</span></label>` : `<div class="form-options"><label class="check-row"><input type="checkbox" name="remember" /><span>Remember me</span></label><a href="#forgot" data-static-link>Forgot password?</a></div>`}<div class="form-message" role="alert" aria-live="polite"></div><button class="button button-primary auth-submit" type="submit">${signup ? "Create account" : "Sign in"} ${icon("arrow")}</button><p class="auth-switch">${signup ? "Already have an account?" : "New to Brightcone?"} <a href="${authSwitchHref(signup ? "/signin" : "/signup")}">${signup ? "Sign in" : "Create an account"}</a></p></form></div></section></main>`;
}

function dashboardShell(user: User, content: string, active: string): string {
  const initial = escapeHtml(user.name.charAt(0).toUpperCase() || "A");
  const pageName = active[0].toUpperCase() + active.slice(1);
  return `<div class="app-shell"><aside class="sidebar" id="sidebar"><div class="sidebar-brand">${brand()}</div><nav class="side-nav"><a class="${active === "overview" ? "active" : ""}" href="#/app">${icon("grid")}<span>Overview</span></a><a class="${active === "projects" ? "active" : ""}" href="#/projects">${icon("folder")}<span>Projects</span></a></nav><div class="side-label">PREFERENCES</div><nav class="side-nav"><a class="${active === "settings" ? "active" : ""}" href="#/settings">${icon("settings")}<span>Settings</span></a><a href="#/docs">${icon("book")}<span>Documentation</span>${icon("arrow","side-external")}</a></nav><div class="sidebar-bottom"><div class="help-card"><span class="help-icon">✦</span><b>Need a hand?</b><p>We're here to help you get started.</p><a href="#/docs">Visit documentation ${icon("arrow")}</a></div><button class="user-menu" data-logout><span class="user-avatar">${initial}</span><span><b>${escapeHtml(user.name)}</b><small>${escapeHtml(user.email)}</small></span>${icon("logout","logout-icon")}</button></div></aside><div class="mobile-sidebar-overlay" data-close-menu></div><main class="app-content"><header class="app-topbar"><button class="icon-button mobile-side-menu" data-side-menu aria-label="Open menu">${icon("menu")}</button><div class="breadcrumbs"><b>${pageName}</b></div><div class="topbar-right">${themeToggle()}<span class="topbar-avatar">${initial}</span></div></header>${content}</main></div>`;
}

function emptyProjects(): string {
  return `<div class="empty-projects"><div class="empty-illustration"><div class="empty-orbit empty-orbit-one"></div><div class="empty-orbit empty-orbit-two"></div><div class="empty-center">${icon("globe")}</div><span class="empty-spark spark-one">✦</span><span class="empty-spark spark-two">✧</span></div><h3>Your projects will live here</h3><p>Add the website you want to understand and manage your projects here.</p><button class="button button-primary" data-create>${icon("plus")} Create your first project</button></div>`;
}

async function dashboard(user: User): Promise<string> {
  const projects = await projectService.list();
  const recent = projects.slice(0, 4);
  const today = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date()).toUpperCase();
  const content = `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">${today}</div><h1 data-dashboard-greeting></h1><p>Here's what's happening with your projects today.</p></div><button class="button button-primary" data-create>${icon("plus")} Create project</button></div><div class="metric-grid"><article class="metric-card"><div class="metric-label">${icon("folder")} Total projects</div><strong>${projects.length}</strong><span>${projects.length === 0 ? "Create your first project to get started" : "Your active projects"}</span></article><article class="metric-card muted-metric"><div class="metric-label">${icon("replay")} Total sessions <span class="info-dot">i</span></div><strong>—</strong><span>No session data yet</span></article><article class="metric-card muted-metric"><div class="metric-label">${icon("analytics")} Total page views <span class="info-dot">i</span></div><strong>—</strong><span>No page-view data yet</span></article></div><section class="projects-panel"><div class="panel-heading"><div><h2>Recent projects</h2><p>Your websites, all in one place.</p></div>${projects.length ? `<button class="button button-outline button-small" data-create>${icon("plus")} Add project</button>` : ""}</div>${recent.length ? `<div class="project-list">${recent.map((project) => projectRow(project)).join("")}</div>${projects.length > 4 ? `<a class="view-all" href="#/projects">View all projects ${icon("arrow")}</a>` : ""}` : emptyProjects()}</section></section>`;
  return dashboardShell(user, content, "overview");
}

async function projectsPage(user: User): Promise<string> {
  const projects = await projectService.list();
  const content = `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT MANAGEMENT</div><h1>Projects</h1><p>Manage the websites connected to your account.</p></div><button class="button button-primary" data-create>${icon("plus")} Create project</button></div><section class="projects-panel"><div class="panel-heading"><div><h2>All projects</h2><p>${projects.length} ${projects.length === 1 ? "website" : "websites"}</p></div></div>${projects.length ? `<div class="project-list">${projects.map((project) => projectRow(project)).join("")}</div>` : emptyProjects()}</section></section>`;
  return dashboardShell(user, content, "projects");
}

function projectRow(project: Project): string {
  return `<article class="project-row"><span class="project-logo">${icon("globe")}</span><span class="project-info"><b>${escapeHtml(project.name)}</b><small>${escapeHtml(project.url)}</small></span><span class="industry-chip">${escapeHtml(project.industry)}</span><span class="project-created">Created ${new Date(project.createdAt).toLocaleDateString()}</span><a class="button button-outline button-small project-dashboard-link" href="#/projects/${encodeURIComponent(project.id)}/dashboard">View Dashboard ${icon("arrow")}</a><a class="project-detail-link" href="#/projects/${encodeURIComponent(project.id)}" aria-label="View ${escapeHtml(project.name)} project details">${icon("arrow")}</a></article>`;
}

function projectDetails(project: Project | null, user: User): string {
  if (!project) {
    return dashboardShell(user, `<section class="dashboard-page"><div class="back-link"><a href="#/projects">← Back to projects</a></div><div class="not-found"><h1>Project not found</h1><p>This project is no longer available.</p><a class="button button-primary" href="#/projects">Back to projects</a></div></section>`, "projects");
  }
  const content = `<section class="dashboard-page detail-page"><div class="back-link"><a href="#/projects">← All projects</a><div class="project-action-buttons"><button class="button button-outline button-small" data-project-settings="${escapeHtml(project.id)}">${icon("settings")} Project settings</button><button class="button button-danger button-small" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete Project</button></div></div><div class="project-title"><span class="project-logo project-logo-large">${icon("globe")}</span><div><span class="eyebrow">PROJECT OVERVIEW</span><h1>${escapeHtml(project.name)}</h1><a href="${escapeHtml(project.url)}" target="_blank" rel="noreferrer">${escapeHtml(project.url)} ↗</a></div></div><div class="detail-grid"><article class="detail-card"><div class="detail-card-heading"><div><h2>Project details</h2><p>Basic information about your website.</p></div>${icon("settings")}</div><dl class="detail-list"><div><dt>Website name</dt><dd>${escapeHtml(project.name)}</dd></div><div><dt>Website URL</dt><dd>${escapeHtml(project.url)}</dd></div><div><dt>Industry</dt><dd>${escapeHtml(project.industry)}</dd></div><div><dt>Created</dt><dd>${new Date(project.createdAt).toLocaleDateString()}</dd></div><div><dt>Project key</dt><dd class="key-unavailable">Not available</dd></div></dl><div class="key-note">${icon("lock")} Project keys are encrypted at rest and retrievable by the authenticated owner.</div></article>${installSdkCard(project)}</div><section class="project-activity"><div><h2>Activity</h2><p>Session activity will appear here when available.</p></div><span class="empty-status">${icon("replay")} No session data yet</span></section></section>`;
  return dashboardShell(user, content, "projects");
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return minutes ? `${minutes}m ${remainder}s` : `${remainder}s`;
}

function safeRecordedPageUrl(value: string): string {
  try {
    const url = new URL(value, window.location.href);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "Page URL unavailable";
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return "Page URL unavailable";
  }
}

function projectDashboardShell(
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

function sessionLink(projectId: string, session: SessionSummary): string {
  return `#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(session.session_id)}`;
}

function sessionRow(projectId: string, session: SessionSummary): string {
  const started = new Date(session.started_at);
  const page = session.page_url ? safeRecordedPageUrl(session.page_url) : "Page URL unavailable";
  const environment = `${session.device_category} · ${session.browser_name} ${session.browser_version} · ${session.os_name} ${session.os_version}`;
  const statusClass = session.recording_status.toLowerCase();
  return `<a class="recording-row" href="${sessionLink(projectId, session)}"><span class="recording-main"><b>${escapeHtml(session.session_id)}</b><small>${escapeHtml(page)}</small><small class="recording-environment">${escapeHtml(environment)}</small></span><span class="recording-status recording-status-${statusClass}">${escapeHtml(session.recording_status)}</span><span>${started.toLocaleString()}</span><span>${formatDuration(session.duration_seconds)}</span><span>${session.click_count} clicks</span><span>${session.scroll_event_count} scrolls · ${session.scroll_depth_percent}% max</span><span>${session.total_event_count} events</span><span>${session.frustration_events} frustration events</span></a>`;
}

function metadataBreakdownMarkup(items: MetadataBreakdown[]): string {
  if (!items.length) {
    return `<p class="analytics-empty">No recorded session metadata yet.</p>`;
  }
  return `<ul class="metadata-breakdown-list">${items.map((item) => {
    const version = item.version && item.version !== "Unknown"
      ? ` <small>${escapeHtml(item.version)}</small>`
      : "";
    return `<li><span>${escapeHtml(item.name)}${version}</span><b>${item.sessions.toLocaleString()}</b></li>`;
  }).join("")}</ul>`;
}

function projectOverview(
  user: User,
  project: Project,
  analytics: ProjectAnalytics,
): string {
  const trend = analytics.session_trends;
  const peak = Math.max(1, ...trend.map((item) => item.sessions));
  const hasSessions = analytics.total_sessions > 0;
  const trendMarkup = trend.length
    ? trend.map((item) => `<div class="trend-column" title="${escapeHtml(item.date)}: ${item.sessions} sessions"><span style="height:${Math.max(4, Math.round(item.sessions / peak * 100))}%"></span><small>${escapeHtml(item.date.slice(5))}</small></div>`).join("")
    : `<p class="analytics-empty">Session trends will appear after your first recorded session.</p>`;
  const pageMarkup = analytics.most_visited_pages.length
    ? `<ol class="page-rank-list">${analytics.most_visited_pages.map((page) => `<li><span>${escapeHtml(page.page_url)}</span><b>${page.views}</b></li>`).join("")}</ol>`
    : `<p class="analytics-empty">No page views recorded yet.</p>`;
  const recentMarkup = analytics.recent_sessions.length
    ? `<div class="recording-list">${analytics.recent_sessions.map((session) => sessionRow(project.id, session)).join("")}</div>`
    : `<div class="project-empty-state"><span>${icon("replay")}</span><h2>No recordings yet</h2><p>Once the SDK is installed and records a session, project analytics will appear here.</p><a class="button button-outline button-small" href="#/projects/${encodeURIComponent(project.id)}/settings">Install the SDK</a></div>`;
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT OVERVIEW</div><h1>${escapeHtml(project.name)}</h1><p>Analytics and visitor activity for ${escapeHtml(project.url)}.</p></div><a class="button button-primary" href="#/projects/${encodeURIComponent(project.id)}/recordings">${icon("replay")} View recordings</a></div><div class="metric-grid project-metric-grid"><article class="metric-card"><div class="metric-label">${icon("replay")} Total sessions</div><strong>${analytics.total_sessions.toLocaleString()}</strong><span>Recorded sessions for this project</span></article><article class="metric-card"><div class="metric-label">${icon("globe")} Page views</div><strong>${analytics.total_page_views.toLocaleString()}</strong><span>Page views received by the backend</span></article><article class="metric-card"><div class="metric-label">${icon("analytics")} Average duration</div><strong>${formatDuration(analytics.average_session_duration_seconds)}</strong><span>Based on recorded event timestamps</span></article><article class="metric-card"><div class="metric-label">${icon("click")} Total clicks</div><strong>${analytics.total_clicks.toLocaleString()}</strong><span>Tracked clicks in this project</span></article><article class="metric-card"><div class="metric-label">${icon("scroll")} Scroll depth</div><strong>${analytics.scroll_depth_percent}%</strong><span>Average maximum depth per session</span></article></div><div class="analytics-grid"><article class="detail-card"><div class="detail-card-heading"><div><h2>Session activity</h2><p>Sessions grouped by day from recorded page views.</p></div>${icon("analytics")}</div><div class="trend-chart">${trendMarkup}</div></article><article class="detail-card"><div class="detail-card-heading"><div><h2>Most visited pages</h2><p>Pages with recorded page-view events.</p></div>${icon("globe")}</div>${pageMarkup}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Devices</h2><p>Recorded device categories by session.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.device_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Browsers</h2><p>Recorded browsers and major versions.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.browser_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Operating systems</h2><p>Recorded operating systems and versions.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.operating_system_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Recent sessions</h2><p>${hasSessions ? "Latest recorded activity for this project." : "No session data is available yet."}</p></div><a class="text-link" href="#/projects/${encodeURIComponent(project.id)}/recordings">All recordings ${icon("arrow")}</a></div>${recentMarkup}</article></div></section>`;
  return projectDashboardShell(user, project, "dashboard", content);
}

function projectRecordings(
  user: User,
  project: Project,
  sessions: SessionSummary[],
): string {
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">SESSION REPLAY</div><h1>Recordings</h1><p>Recorded sessions for ${escapeHtml(project.name)}.</p></div></div>${sessions.length ? `<div class="recordings-panel"><div class="recording-row recording-header"><span>Session / page</span><span>Status</span><span>Started</span><span>Duration</span><span>Clicks</span><span>Scroll activity</span><span>Events</span><span>Frustration</span></div><div class="recording-list">${sessions.map((session) => sessionRow(project.id, session)).join("")}</div></div>` : `<div class="project-empty-state recordings-empty"><span>${icon("replay")}</span><h2>No recordings yet</h2><p>Sessions will appear here after the Brightcone SDK records events for this project.</p><a class="button button-outline button-small" href="#/projects/${encodeURIComponent(project.id)}/settings">SDK installation settings</a></div>`}</section>`;
  return projectDashboardShell(user, project, "recordings", content);
}

function projectSettings(
  user: User,
  project: Project,
): string {
  const status = project.isActive === false ? "Inactive" : "Active";
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT CONFIGURATION</div><h1>Settings</h1><p>Manage ${escapeHtml(project.name)}, its SDK key, and installation.</p></div><button class="button button-danger" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete project</button></div><article class="detail-card project-settings-card"><div class="detail-card-heading"><div><h2>Project details</h2><p>Changes apply only to this project.</p></div>${icon("settings")}</div><form class="project-settings-form" data-project-settings-form><label class="field-label" for="project-name">Project name</label><input class="text-input" id="project-name" name="name" value="${escapeHtml(project.name)}" required maxlength="200" /><label class="field-label" for="project-url">Website URL</label><input class="text-input" id="project-url" name="url" type="url" value="${escapeHtml(project.url)}" required /><label class="field-label" for="project-industry">Industry</label><input class="text-input" id="project-industry" value="${escapeHtml(project.industry)}" disabled /><label class="field-label">Project status</label><p class="project-status"><span class="${status === "Active" ? "status-active" : "status-inactive"}"></span>${status}</p><div class="form-message settings-message" role="status" aria-live="polite"></div><button class="button button-primary button-small" type="submit">Save changes</button></form></article><article class="detail-card project-key-card"><div class="detail-card-heading"><div><h2>Project key</h2><p>Available only to this authenticated project owner.</p></div>${icon("key")}</div><div class="detail-list"><div><dt>Current key</dt><dd class="key-unavailable">Not available</dd></div></div><p class="key-note">${icon("lock")} The key is encrypted at rest and is never saved in browser storage.</p><div class="form-message key-action-message" role="status" aria-live="polite"></div></article>${installSdkCard(project)}<section class="project-danger-zone"><div><h2>Delete project</h2><p>This permanently deletes this project's settings, key, and recorded events.</p></div><button class="button button-danger button-small" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete project</button></section></section>`;
  return projectDashboardShell(user, project, "settings", content);
}

function projectSessionReplay(
  user: User,
  project: Project,
  session: SessionDetail,
): string {
  const pageUrl = session.page_url
    ? safeRecordedPageUrl(session.page_url)
    : "Page URL unavailable";
  const frustrationEvents = session.events.filter((event) =>
    ["rage_click", "dead_click", "javascript_error", "unhandled_rejection"].includes(event.event_type),
  );
  const frustrationMarkup = frustrationEvents.length
    ? frustrationEvents.map((event) => `<li><b>${escapeHtml(event.event_type.replace(/_/g, " "))}</b><span>${new Date(event.timestamp).toLocaleTimeString()}</span></li>`).join("")
    : `<li class="analytics-empty">No frustration events recorded for this session.</li>`;
  const statusClass = session.recording_status.toLowerCase();
  const content = `<section class="dashboard-page project-dashboard-page"><div class="back-link"><a href="#/projects/${encodeURIComponent(project.id)}/recordings">← Back to recordings</a><span>${escapeHtml(session.session_id)}</span></div><div class="page-heading replay-heading"><div><div class="eyebrow">SESSION REPLAY</div><h1>Session replay</h1><p>Current page: <strong data-current-page-url>${escapeHtml(pageUrl)}</strong></p><div class="replay-session-summary"><span class="recording-status recording-status-${statusClass}">${escapeHtml(session.recording_status)}</span><span>Started ${new Date(session.started_at).toLocaleString()}</span><span>${formatDuration(session.duration_seconds)}</span><span>${session.click_count} clicks</span><span>${session.scroll_event_count} scrolls</span><span>${session.total_event_count} recorded events</span></div></div></div><div class="replay-layout"><div class="replay-player-column"><div class="replay-viewport" data-replay-root><div class="replay-placeholder">${icon("replay")}<p>Loading recorded replay…</p></div></div><div class="replay-controls"><button class="button button-outline button-small" type="button" data-replay-restart disabled>Restart</button><button class="button button-primary button-small" type="button" data-replay-toggle disabled>Play</button><label>Speed <select class="text-input replay-speed" data-replay-speed disabled><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></label><span class="replay-time" data-replay-time>0:00 / ${formatDuration(session.duration_seconds)}</span></div><div class="replay-timeline-wrap"><div class="replay-timeline" data-replay-timeline><div class="replay-progress-line" data-replay-progress></div><div class="timeline-markers" data-timeline-markers></div><input type="range" min="0" max="100" value="0" aria-label="Seek through session replay" data-replay-seek disabled /></div><div class="timeline-legend"><span><i class="click-marker"></i> Click</span><span><i class="scroll-marker"></i> Scroll</span><span><i class="progress-marker"></i> Playback progress</span></div></div></div><aside class="replay-activity"><h2>Recorded scroll</h2><div class="scroll-activity-track"><span class="scroll-activity-thumb" data-scroll-thumb></span></div><strong data-scroll-depth>0% depth</strong><p>The rrweb player replays the recorded page position.</p></aside></div><article class="detail-card replay-activity-timeline"><div class="detail-card-heading"><div><h2>Session activity</h2><p>Select an event to seek the replay.</p></div></div><ol data-replay-activity-list><li class="analytics-empty">Loading recorded activity…</li></ol></article><article class="detail-card frustration-panel"><h2>Frustration events</h2><ul>${frustrationMarkup}</ul></article><div class="form-message replay-message" role="status" aria-live="polite"></div></section>`;
  return projectDashboardShell(user, project, "recordings", content);
}

function installSdkCard(project: Project): string {
  const bundleUrl = SDK_BUNDLE_URL;
  const projectKey = project.projectKey;
  const snippets = bundleUrl && projectKey
    ? {
        html: createInstallSnippet({
          framework: "html",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: API_BASE_URL,
        }),
        "react-vite": createInstallSnippet({
          framework: "react-vite",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: API_BASE_URL,
        }),
        nextjs: createInstallSnippet({
          framework: "nextjs",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: API_BASE_URL,
        }),
      }
    : null;
  const instructions = snippets
    ? `<label class="field-label" for="install-framework">Framework</label><select class="text-input select-input" id="install-framework" data-install-framework data-snippet-html="${escapeHtml(snippets.html)}" data-snippet-react-vite="${escapeHtml(snippets["react-vite"])}" data-snippet-nextjs="${escapeHtml(snippets.nextjs)}"><option value="html">HTML</option><option value="react-vite">React / Vite</option><option value="nextjs">Next.js</option></select><pre class="sdk-code"><code data-install-snippet>${escapeHtml(snippets.html)}</code></pre><div class="sdk-install-actions"><button class="button button-outline button-small" type="button" data-copy-install>${icon("copy")} Copy code</button><span class="sdk-url">SDK bundle: <code>${escapeHtml(bundleUrl)}</code></span></div><div class="form-message install-message" role="status" aria-live="polite"></div><p class="sdk-foot">${icon("shield")} Input values are masked by default. Configure consent and blocked-page rules in your app.</p>`
    : bundleUrl
      ? `<p class="sdk-notice">The project key is unavailable. Rotate it to create a new key and installation snippet.</p>`
      : `<p class="sdk-notice">SDK hosting is not configured. Set <code>VITE_SDK_BUNDLE_URL</code> to the hosted bundle URL, then rebuild the dashboard.</p>`;
  return `<article class="detail-card sdk-card"><div class="detail-card-heading"><div><h2>Install the SDK</h2><p>Connect your website to start learning.</p></div></div>${instructions}</article>`;
}

function simpleAppPage(title: string, description: string, user: User, active: string): string {
  return dashboardShell(user, `<section class="dashboard-page"><div class="page-heading"><div><div class="eyebrow">BRIGHTCONE.AI</div><h1>${title}</h1><p>${description}</p></div></div><div class="coming-panel"><span class="coming-panel-icon">${icon(active === "settings" ? "settings" : "book")}</span><h2>${title} are coming soon</h2><p>This section is coming soon.</p>${active === "docs" ? `<a class="button button-primary" href="#/app">Back to overview ${icon("arrow")}</a>` : ""}</div></section>`, active);
}

function showProjectModal(): void {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `<section class="project-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button class="modal-close icon-button" data-modal-close aria-label="Close dialog">×</button><div class="modal-icon">${icon("globe")}</div><span class="eyebrow">NEW PROJECT</span><h2 id="modal-title">Add your website</h2><p class="modal-intro">Create a project to organize insights for your website.</p><form id="project-form" novalidate><label class="field-label" for="website-name">Website name <span>*</span></label><input class="text-input" id="website-name" name="name" placeholder="e.g. Acme Store" required maxlength="200" /><label class="field-label" for="website-url">Website URL <span>*</span></label><input class="text-input" id="website-url" name="url" type="url" placeholder="https://example.com" required /><label class="field-label" for="website-industry">Website industry <span>*</span></label><select class="text-input select-input" id="website-industry" name="industry" required><option value="">Select an industry</option><option>Technology</option><option>Healthcare</option><option>Finance &amp; Banking</option><option>E-commerce &amp; Retail</option><option>Education</option><option>Manufacturing</option><option>Media &amp; Entertainment</option><option>Travel &amp; Hospitality</option><option>Real Estate</option><option>Other</option></select><div class="form-message" role="alert" aria-live="polite"></div><div class="modal-actions"><button type="button" class="button button-outline" data-modal-close>Cancel</button><button type="submit" class="button button-primary">Create project ${icon("arrow")}</button></div></form></section>`;
  root.appendChild(overlay);
  updateFormConstraints(overlay);
  overlay.querySelector<HTMLInputElement>("#website-name")?.focus();
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay || (event.target as HTMLElement).closest("[data-modal-close]")) overlay.remove();
  });
  overlay.querySelector<HTMLFormElement>("#project-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const message = form.querySelector<HTMLElement>(".form-message");
    const name = form.elements.namedItem("name") as HTMLInputElement;
    const url = form.elements.namedItem("url") as HTMLInputElement;
    const industry = form.elements.namedItem("industry") as HTMLSelectElement;
    message?.classList.remove("error", "success");
    if (!name.value.trim()) {
      setMessage(message, "Please enter a website name.", "error");
      name.focus();
      return;
    }
    try {
      const parsed = new URL(url.value.trim());
      if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) throw new Error();
    } catch {
      setMessage(message, "Enter a valid website URL, including https://.", "error");
      url.focus();
      return;
    }
    if (!industry.value) {
      setMessage(message, "Please select a website industry.", "error");
      industry.focus();
      return;
    }
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) {
      submit.disabled = true;
      submit.innerHTML = '<span class="spinner"></span> Creating project…';
    }
    try {
      const project = await projectService.create({ name: name.value, url: url.value, industry: industry.value });
      setMessage(message, "Project created successfully. Opening project overview…", "success");
      window.setTimeout(() => {
        overlay.remove();
        navigate(`/projects/${encodeURIComponent(project.id)}`);
      }, 450);
    } catch (error) {
      if (submit) {
        submit.disabled = false;
        submit.innerHTML = `Create project ${icon("arrow")}`;
      }
      setMessage(message, error instanceof Error ? error.message : "Unable to create project. Please try again.", "error");
    }
  });
}

function showDeleteProjectDialog(projectId: string): void {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `<section class="project-modal delete-project-modal" role="dialog" aria-modal="true" aria-labelledby="delete-project-title" aria-describedby="delete-project-message"><button class="modal-close icon-button" data-modal-close aria-label="Close dialog">×</button><div class="modal-icon delete-modal-icon">${icon("trash")}</div><span class="eyebrow">PROJECT MANAGEMENT</span><h2 id="delete-project-title">Delete Project?</h2><p class="modal-intro" id="delete-project-message">Are you sure you want to delete this project? This action cannot be undone.</p><p class="delete-related-notice">Replay events belonging to this project will also be permanently deleted. Other projects are unaffected.</p><form><div class="form-message" role="alert" aria-live="polite"></div><div class="modal-actions"><button type="button" class="button button-outline" data-modal-close>Cancel</button><button type="submit" class="button button-danger">Delete Project ${icon("trash")}</button></div></form></section>`;
  root.appendChild(overlay);

  const close = (): void => {
    window.removeEventListener("keydown", onKeyDown);
    overlay.remove();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") close();
  };
  window.addEventListener("keydown", onKeyDown);
  overlay.querySelector<HTMLButtonElement>("[data-modal-close]")?.focus();
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay || (event.target as HTMLElement).closest("[data-modal-close]")) close();
  });
  overlay.querySelector<HTMLFormElement>("form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const message = form.querySelector<HTMLElement>(".form-message");
    const buttons = form.querySelectorAll<HTMLButtonElement>("button");
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');

    if (serviceMode !== "api") {
      setMessage(message, "Project deletion is unavailable in preview mode. No project was deleted.", "error");
      return;
    }

    buttons.forEach((button) => {
      button.disabled = true;
    });
    if (submit) {
      submit.setAttribute("aria-busy", "true");
      submit.innerHTML = `<span class="spinner"></span> Deleting…`;
    }

    try {
      await projectService.delete(projectId);
      close();
      pendingNotification = "Project deleted successfully.";
      navigate("/projects");
    } catch (error) {
      buttons.forEach((button) => {
        button.disabled = false;
      });
      if (submit) {
        submit.removeAttribute("aria-busy");
        submit.innerHTML = `Delete Project ${icon("trash")}`;
      }
      setMessage(
        message,
        error instanceof Error ? error.message : "Unable to delete the project. Please try again.",
        "error",
      );
    }
  });
}

function setMessage(element: HTMLElement | null, message: string, state: "error" | "success"): void {
  if (!element) return;
  element.textContent = message;
  element.classList.add(state);
}

function setAuthLoading(
  form: HTMLFormElement,
  mode: "signin" | "signup",
  loading: boolean,
): void {
  const submit = form.querySelector<HTMLButtonElement>(".auth-submit");
  if (!submit) return;
  submit.disabled = loading;
  if (loading) {
    submit.setAttribute("aria-busy", "true");
    submit.innerHTML = `<span class="spinner"></span> ${mode === "signup" ? "Creating account…" : "Signing in…"}`;
  } else {
    submit.removeAttribute("aria-busy");
    submit.innerHTML = `${mode === "signup" ? "Create account" : "Sign in"} ${icon("arrow")}`;
  }
}

function updateFormConstraints(container: ParentNode = root): void {
  const password = container.querySelector<HTMLInputElement>("#password");
  const confirmPassword = container.querySelector<HTMLInputElement>("#confirm-password");
  if (password?.form?.dataset.mode === "signup") {
    password.minLength = 12;
    password.placeholder = "At least 12 characters";
    if (confirmPassword) confirmPassword.minLength = 12;
  }
  const websiteName = container.querySelector<HTMLInputElement>("#website-name");
  if (websiteName) websiteName.maxLength = 160;
}

function renderProjectKey(project: Project): void {
  const keyValue = root.querySelector<HTMLElement>(".key-unavailable");
  if (!keyValue) return;

  if (project.projectKey) {
    keyValue.classList.remove("key-unavailable");
    keyValue.classList.add("key-issued");
    keyValue.innerHTML = `<div class="project-key-control"><code>${escapeHtml(project.projectKey)}</code><button class="button button-outline button-small" type="button" data-copy-project-key="${escapeHtml(project.projectKey)}" aria-label="Copy project key">${icon("copy")} Copy</button></div>`;
  } else if (serviceMode === "api") {
    keyValue.innerHTML = `<div class="project-key-control"><code>${escapeHtml(project.keyPrefix || "Unavailable")}</code><button class="button button-outline button-small" type="button" data-rotate-project-key>${icon("key")} Rotate key</button></div>`;
  }

  const note = root.querySelector<HTMLElement>(".key-note");
  if (serviceMode === "api" && note && !root.querySelector(".key-action-message")) {
    const notice = document.createElement("div");
    notice.className = "form-message key-action-message";
    notice.setAttribute("role", "status");
    note.insertAdjacentElement("afterend", notice);
  }
  if (note && project.projectKey) {
    note.replaceChildren(
      note.querySelector("svg") ?? document.createTextNode(""),
      document.createTextNode(" Retrieved securely for this project owner. The key is encrypted at rest and not saved in browser storage."),
    );
  } else if (note && serviceMode === "api") {
    note.replaceChildren(
      note.querySelector("svg") ?? document.createTextNode(""),
      document.createTextNode(" This key cannot be recovered. Rotate it to create a new key and update your SDK installation."),
    );
  }
  const sdkCard = root.querySelector<HTMLElement>(".sdk-card");
  if (sdkCard) sdkCard.outerHTML = installSdkCard(project);
}

function serviceErrorPage(message: string): string {
  return `<main class="auth-page"><section class="auth-main"><div class="auth-box"><span class="eyebrow">BRIGHTCONE.AI</span><h1>Unable to load this page</h1><p>${escapeHtml(message)}</p><button class="button button-primary" type="button" data-retry>Try again</button><a class="auth-back" href="#/">Return home</a></div></section></main>`;
}

function updateThemeButton(button: HTMLButtonElement, theme: "light" | "dark"): void {
  const isDark = theme === "dark";
  const targetTheme = isDark ? "light" : "dark";
  button.innerHTML = icon(isDark ? "sun" : "moon");
  button.setAttribute("aria-label", `Switch to ${targetTheme} mode`);
  button.setAttribute("title", `Switch to ${targetTheme} mode`);
  button.setAttribute("aria-pressed", String(isDark));
}

function attachInteractions(): void {
  root?.querySelectorAll<HTMLButtonElement>("[data-create]").forEach((button) => {
    button.addEventListener("click", showProjectModal);
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-delete-project]").forEach((button) => {
    button.addEventListener("click", () => {
      const projectId = button.dataset.deleteProject;
      if (projectId) showDeleteProjectDialog(projectId);
    });
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const theme = toggleTheme();
      root.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]").forEach((toggle) => {
        updateThemeButton(toggle, theme);
      });
    });
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.toggle ?? "") as HTMLInputElement | null;
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
      button.setAttribute("aria-label", input.type === "password" ? "Show password" : "Hide password");
    });
  });
  root?.querySelector<HTMLFormElement>("#auth-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const message = form.querySelector<HTMLElement>(".form-message");
    message?.classList.remove("error", "success");
    const data = new FormData(form);
    const mode = form.dataset.mode;
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (mode === "signup") {
      const name = String(data.get("name") ?? "");
      if (name.trim().length < 2) {
        setMessage(message, "Please enter your full name.", "error");
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setMessage(message, "Enter a valid work email address.", "error");
        return;
      }
      if (password.length < 12) {
        setMessage(message, "Use at least 12 characters for your password.", "error");
        return;
      }
      if (password !== data.get("confirmPassword")) {
        setMessage(message, "Your passwords do not match.", "error");
        return;
      }
      if (!data.has("terms")) {
        setMessage(message, "Please accept the terms to continue.", "error");
        return;
      }
      setAuthLoading(form, "signup", true);
      try {
        await authService.signUp(name, email, password);
        navigate(`/signin?created=true&returnTo=${encodeURIComponent(authReturnTo())}`);
      } catch (error) {
        setMessage(message, error instanceof Error ? error.message : "Unable to create your account.", "error");
      } finally {
        setAuthLoading(form, "signup", false);
      }
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setMessage(message, "Enter a valid email address.", "error");
      return;
    }
    if (!password) {
      setMessage(message, "Please enter your password.", "error");
      return;
    }
    setAuthLoading(form, "signin", true);
    try {
      await authService.signIn(email, password, data.has("remember"));
      navigate(authReturnTo());
    } catch (error) {
      setMessage(message, error instanceof Error ? error.message : "Unable to sign in.", "error");
    } finally {
      setAuthLoading(form, "signin", false);
    }
  });
  root?.querySelector<HTMLButtonElement>("[data-logout]")?.addEventListener("click", () => {
    void (async () => {
      try {
        await authService.signOut();
        navigate("/signin");
      } catch (error) {
        root.innerHTML = serviceErrorPage(
          error instanceof Error ? error.message : "Unable to sign out.",
        );
        attachInteractions();
      } finally {
        projectService.clearEphemeralKeys();
      }
    })();
  });
  root?.querySelector<HTMLButtonElement>("[data-side-menu]")?.addEventListener("click", () => {
    document.querySelector(".sidebar")?.classList.add("sidebar-open");
    document.querySelector(".mobile-sidebar-overlay")?.classList.add("visible");
  });
  root?.querySelector("[data-close-menu]")?.addEventListener("click", closeSidebar);
  root?.querySelector<HTMLButtonElement>("[data-menu]")?.addEventListener("click", () => {
    document.getElementById("nav-links")?.classList.toggle("nav-open");
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-project-settings]").forEach((button) => {
    button.addEventListener("click", () => {
      const projectId = button.dataset.projectSettings;
      if (projectId) navigate(`/projects/${encodeURIComponent(projectId)}/settings`);
    });
  });
  root?.querySelector<HTMLFormElement>("[data-project-settings-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const message = form.querySelector<HTMLElement>(".settings-message");
    const name = form.elements.namedItem("name") as HTMLInputElement;
    const url = form.elements.namedItem("url") as HTMLInputElement;
    const projectId = decodeURIComponent(route().split("?")[0].split("/")[2] ?? "");
    try {
      await projectService.update(projectId, { name: name.value, url: url.value });
      pendingNotification = "Project settings saved.";
      await render();
    } catch (error) {
      setMessage(
        message,
        error instanceof Error ? error.message : "Unable to save project settings.",
        "error",
      );
    }
  });
  root?.querySelectorAll<HTMLAnchorElement>("[data-static-link]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const form = root?.querySelector<HTMLFormElement>("#auth-form");
      setMessage(
        form?.querySelector<HTMLElement>(".form-message") ?? null,
        serviceMode === "api"
          ? "This page is not available in the current application phase."
          : "This page will be available when account services are connected.",
        "error",
      );
    });
  });
  if (route().startsWith("/signin") && new URLSearchParams(route().split("?")[1]).get("created")) {
    setMessage(
      root?.querySelector<HTMLElement>(".form-message") ?? null,
      serviceMode === "mock"
        ? "Account created in this preview. Sign in with your new details."
        : "Account created. Sign in with your new details.",
      "success",
    );
  }
  root?.querySelector<HTMLButtonElement>("[data-retry]")?.addEventListener("click", () => {
    void render();
  });
  root?.querySelector<HTMLButtonElement>("[data-copy-project-key]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const key = button.dataset.copyProjectKey;
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      button.innerHTML = `${icon("check")} Copied`;
    } catch {
      const notice = root?.querySelector<HTMLElement>(".key-action-message") ?? null;
      setMessage(notice, "Clipboard access is unavailable in this browser.", "error");
    }
  });
  root?.querySelector<HTMLSelectElement>("[data-install-framework]")?.addEventListener("change", (event) => {
    const select = event.currentTarget as HTMLSelectElement;
    const framework = select.value as InstallFramework;
    const dataKey: Record<InstallFramework, string> = {
      html: "snippetHtml",
      "react-vite": "snippetReactVite",
      nextjs: "snippetNextjs",
    };
    const snippet = select.dataset[dataKey[framework]];
    const target = root?.querySelector<HTMLElement>("[data-install-snippet]");
    if (snippet && target) target.textContent = snippet;
  });
  root?.querySelector<HTMLButtonElement>("[data-copy-install]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const snippet = root?.querySelector<HTMLElement>("[data-install-snippet]")?.textContent;
    const notice = root?.querySelector<HTMLElement>(".install-message") ?? null;
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setMessage(notice, "Installation code copied.", "success");
    } catch {
      setMessage(notice, "Clipboard access is unavailable in this browser.", "error");
    }
    button.disabled = false;
  });
  root?.querySelector<HTMLButtonElement>("[data-rotate-project-key]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    if (!window.confirm("The current project key will stop working. Rotate it now?")) return;
    button.disabled = true;
    try {
      const projectId = decodeURIComponent(route().split("?")[0].split("/")[2] ?? "");
      await projectService.rotateKey(projectId);
      await render();
    } catch (error) {
      button.disabled = false;
      const notice = root?.querySelector<HTMLElement>(".key-action-message") ?? null;
      setMessage(
        notice,
        error instanceof Error ? error.message : "Unable to rotate the project key.",
        "error",
      );
    }
  });
}

function closeSidebar(): void {
  document.querySelector(".sidebar")?.classList.remove("sidebar-open");
  document.querySelector(".mobile-sidebar-overlay")?.classList.remove("visible");
}

let activeReplayer: Replayer | null = null;
let replayFrame: number | null = null;

function stopReplayPlayer(): void {
  if (replayFrame !== null) cancelAnimationFrame(replayFrame);
  replayFrame = null;
  activeReplayer?.destroy();
  activeReplayer = null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function replayEvent(value: RecordedEvent): eventWithTime | null {
  if (
    !value.event_type.startsWith("rrweb:") ||
    !isObjectRecord(value.data) ||
    typeof value.data.type !== "number" ||
    typeof value.data.timestamp !== "number" ||
    !isObjectRecord(value.data.data)
  ) {
    return null;
  }
  return value.data as eventWithTime;
}

interface ReplayActivity {
  event: RecordedEvent;
  offset: number;
  label: string;
  detail: string;
  markerClass: "click-marker" | "scroll-marker" | null;
}

function replayActivities(
  events: RecordedEvent[],
  startTime: number,
): ReplayActivity[] {
  let pageViews = 0;
  const activities: ReplayActivity[] = [];
  events.forEach((event) => {
    let label: string | null = null;
    let detail = "";
    let markerClass: ReplayActivity["markerClass"] = null;
    const data = event.data;
    if (event.event_type === "page_view") {
      label = pageViews === 0 ? "Page view" : "Navigation";
      pageViews += 1;
      detail = typeof data.page_url === "string"
        ? safeRecordedPageUrl(data.page_url)
        : "";
    } else if (event.event_type === "navigation") {
      label = "Navigation";
      detail = typeof data.page_url === "string"
        ? safeRecordedPageUrl(data.page_url)
        : "";
    } else if (event.event_type === "click") {
      label = "Click";
      detail = typeof data.target_tag === "string"
        ? `${data.target_tag.toLowerCase()} interaction`
        : "Recorded pointer interaction";
      markerClass = "click-marker";
    } else if (event.event_type === "scroll") {
      label = "Scroll";
      const depth = typeof data.depth_percent === "number"
        ? `${Math.round(data.depth_percent)}% depth`
        : "Scroll position changed";
      detail = depth;
      markerClass = "scroll-marker";
    } else if (event.event_type === "javascript_error") {
      label = "JavaScript error";
    } else if (event.event_type === "unhandled_rejection") {
      label = "Unhandled rejection";
    } else if (
      event.event_type === "custom" ||
      event.event_type === "custom_event" ||
      event.event_type.startsWith("custom:")
    ) {
      label = "Custom event";
    }
    if (label) {
      activities.push({
        event,
        offset: Math.max(0, new Date(event.timestamp).getTime() - startTime),
        label,
        detail,
        markerClass,
      });
    }
  });
  return activities;
}

function mountReplayPlayer(session: SessionDetail): void {
  const container = root.querySelector<HTMLElement>("[data-replay-root]");
  const seek = root.querySelector<HTMLInputElement>("[data-replay-seek]");
  const toggle = root.querySelector<HTMLButtonElement>("[data-replay-toggle]");
  const restart = root.querySelector<HTMLButtonElement>("[data-replay-restart]");
  const speed = root.querySelector<HTMLSelectElement>("[data-replay-speed]");
  const progress = root.querySelector<HTMLElement>("[data-replay-progress]");
  const markers = root.querySelector<HTMLElement>("[data-timeline-markers]");
  const timeLabel = root.querySelector<HTMLElement>("[data-replay-time]");
  const scrollThumb = root.querySelector<HTMLElement>("[data-scroll-thumb]");
  const scrollDepth = root.querySelector<HTMLElement>("[data-scroll-depth]");
  const activityList = root.querySelector<HTMLOListElement>("[data-replay-activity-list]");
  const currentPageUrl = root.querySelector<HTMLElement>("[data-current-page-url]");
  const message = root.querySelector<HTMLElement>(".replay-message");
  if (
    !container ||
    !seek ||
    !toggle ||
    !restart ||
    !speed ||
    !progress ||
    !markers ||
    !timeLabel ||
    !activityList
  ) return;

  const events = session.events
    .map((event) => ({ event, rrweb: replayEvent(event) }))
    .filter((entry): entry is { event: RecordedEvent; rrweb: eventWithTime } => entry.rrweb !== null);
  const rrwebStart = events[0]?.rrweb.timestamp ?? new Date(session.started_at).getTime();
  const activityEvents = replayActivities(session.events, rrwebStart);
  const renderActivityList = (playerAvailable: boolean): void => {
    activityList.innerHTML = activityEvents.length
      ? activityEvents.map((activity, index) => {
        const time = formatDuration(activity.offset / 1000);
        const detail = activity.detail
          ? `<small>${escapeHtml(activity.detail)}</small>`
          : "";
        return `<li><button type="button" class="replay-activity-item" data-activity-index="${index}" data-activity-offset="${activity.offset}" ${playerAvailable ? "" : "disabled"}><time>${time}</time><span><b>${escapeHtml(activity.label)}</b>${detail}</span></button></li>`;
      }).join("")
      : `<li class="analytics-empty">No activity events were recorded.</li>`;
  };
  if (!events.some(({ rrweb }) => rrweb.type === 2)) {
    container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>This session has no rrweb snapshot events to play.</p></div>`;
    renderActivityList(false);
    setMessage(message, "Replay data is not available for this session.", "error");
    return;
  }

  try {
    container.replaceChildren();
    const player = new Replayer(events.map(({ rrweb }) => rrweb), {
      root: container,
      mouseTail: true,
      showWarning: false,
    });
    activeReplayer = player;
    renderActivityList(true);
    const duration = Math.max(
      player.getMetaData().totalTime,
      session.duration_seconds * 1000,
    );
    seek.max = String(duration);
    seek.disabled = false;
    toggle.disabled = false;
    restart.disabled = false;
    speed.disabled = false;
    player.pause(0);

    markers.innerHTML = activityEvents
      .filter((activity) => activity.markerClass !== null)
      .map((activity) => {
      const { offset, markerClass, label } = activity;
      const position = duration ? Math.min(100, offset / duration * 100) : 0;
      return `<span class="timeline-marker ${markerClass}" style="left:${position}%" title="${escapeHtml(label)} activity"></span>`;
    }).join("");

    const updatePlayback = (): void => {
      const current = Math.max(0, Math.min(duration, player.getCurrentTime()));
      seek.value = String(current);
      progress.style.width = `${duration ? current / duration * 100 : 0}%`;
      timeLabel.textContent = `${formatDuration(current / 1000)} / ${formatDuration(duration / 1000)}`;
      toggle.textContent = player.isPlaying() ? "Pause" : "Play";
      const activeScroll = [...activityEvents]
        .reverse()
        .find(({ event, offset }) => event.event_type === "scroll" && offset <= current);
      if (activeScroll && scrollThumb && scrollDepth) {
        const data = activeScroll.event.data;
        const y = typeof data.y === "number" ? data.y : 0;
        const documentHeight = typeof data.document_height === "number" ? data.document_height : 0;
        const viewportHeight = typeof data.viewport_height === "number" ? data.viewport_height : 0;
        const position = documentHeight > viewportHeight
          ? Math.max(0, Math.min(100, y / (documentHeight - viewportHeight) * 100))
          : 0;
        const depth = typeof data.depth_percent === "number" ? Math.round(data.depth_percent) : 0;
        scrollThumb.style.top = `${position}%`;
        scrollDepth.textContent = `${depth}% depth`;
      } else if (scrollThumb && scrollDepth) {
        scrollThumb.style.top = "0%";
        scrollDepth.textContent = "0% depth";
      }
      const activePage = [...activityEvents]
        .reverse()
        .find(({ event, offset }) => event.event_type === "page_view" && offset <= current);
      if (activePage && currentPageUrl) {
        const pageUrl = activePage.event.data.page_url;
        if (typeof pageUrl === "string") {
          currentPageUrl.textContent = safeRecordedPageUrl(pageUrl);
        }
      }
      let activeActivityIndex = -1;
      activityEvents.forEach((activity, index) => {
        if (activity.offset <= current) activeActivityIndex = index;
      });
      activityList.querySelectorAll<HTMLButtonElement>("[data-activity-index]").forEach((button) => {
        const isCurrent = Number(button.dataset.activityIndex) === activeActivityIndex;
        button.classList.toggle("active", isCurrent);
        if (isCurrent) button.setAttribute("aria-current", "time");
        else button.removeAttribute("aria-current");
      });
      if (player.isPlaying() && replayFrame === null) {
        replayFrame = requestAnimationFrame(updatePlayback);
      }
      else replayFrame = null;
    };

    toggle.addEventListener("click", () => {
      if (player.isPlaying()) player.pause();
      else player.play(Number(seek.value));
      updatePlayback();
    });
    restart.addEventListener("click", () => {
      player.pause(0);
      player.play(0);
      updatePlayback();
    });
    seek.addEventListener("input", () => {
      const resume = player.isPlaying();
      player.pause(Number(seek.value));
      if (resume) player.play(Number(seek.value));
      updatePlayback();
    });
    speed.addEventListener("change", () => player.setConfig({ speed: Number(speed.value) }));
    activityList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>("[data-activity-offset]");
      if (!button || button.disabled) return;
      player.pause(Number(button.dataset.activityOffset));
      updatePlayback();
    });
    player.on("finish", updatePlayback);
    player.on("pause", updatePlayback);
    player.on("play", updatePlayback);
    updatePlayback();
  } catch {
    container.innerHTML = `<div class="replay-placeholder">${icon("replay")}<p>Unable to initialize the recorded replay.</p></div>`;
    setMessage(message, "The saved replay events could not be played.", "error");
  }
}

let renderVersion = 0;
let stopGreetingUpdate: (() => void) | null = null;
let pendingNotification: string | null = null;

function showPendingNotification(): void {
  if (!pendingNotification) return;
  const notification = document.createElement("div");
  notification.className = "toast-notification";
  notification.setAttribute("role", "status");
  notification.setAttribute("aria-live", "polite");
  notification.textContent = pendingNotification;
  pendingNotification = null;
  root.appendChild(notification);
  window.setTimeout(() => notification.remove(), 4_000);
}

async function render(): Promise<void> {
  stopReplayPlayer();
  stopGreetingUpdate?.();
  stopGreetingUpdate = null;
  const version = ++renderVersion;
  const currentRoute = route().split("?")[0];
  let renderedProject: Project | null = null;
  let renderedSession: SessionDetail | null = null;
  let renderedUser: User | null = null;
  if (currentRoute.startsWith("/app") || currentRoute === "/projects" || currentRoute.startsWith("/projects/") || currentRoute === "/settings" || currentRoute === "/docs") {
    root.innerHTML = '<main class="auth-page"><section class="auth-main"><p>Loading…</p></section></main>';
    try {
      const user = await authService.currentUser();
      if (version !== renderVersion) return;
      if (!user) {
        navigate(`/signin?returnTo=${encodeURIComponent(currentRoute)}`);
        return;
      }
      renderedUser = user;
      let page: string;
      if (currentRoute.startsWith("/projects/")) {
        const segments = currentRoute.split("/").filter(Boolean);
        const id = decodeURIComponent(segments[1] ?? "");
        renderedProject = await projectService.get(id);
        if (
          renderedProject &&
          (segments.length === 2 || segments[2] === "settings")
        ) {
          const keyStatus = await projectService.getKeyStatus(id);
          renderedProject = {
            ...renderedProject,
            projectKey: keyStatus.projectKey,
            keyPrefix: keyStatus.keyPrefix,
            isActive: keyStatus.isActive,
            keyRotatedAt: keyStatus.keyRotatedAt,
          };
        }
        if (!renderedProject || segments.length === 2) {
          page = projectDetails(renderedProject, user);
        } else if (segments[2] === "dashboard") {
          page = projectOverview(
            user,
            renderedProject,
            await projectService.analytics(id),
          );
        } else if (segments[2] === "recordings") {
          page = projectRecordings(
            user,
            renderedProject,
            await projectService.sessions(id),
          );
        } else if (segments[2] === "settings") {
          page = projectSettings(user, renderedProject);
        } else if (segments[2] === "sessions" && segments[3]) {
          renderedSession = await projectService.session(
            id,
            decodeURIComponent(segments[3]),
          );
          page = projectSessionReplay(user, renderedProject, renderedSession);
        } else {
          page = projectDetails(null, user);
        }
      } else if (currentRoute === "/projects") {
        page = await projectsPage(user);
      } else if (currentRoute === "/settings") {
        page = simpleAppPage("Settings", "Manage your preferences.", user, "settings");
      } else if (currentRoute === "/docs") {
        page = simpleAppPage("Documentation", "Guides and resources to help you get started.", user, "docs");
      } else {
        page = await dashboard(user);
      }
      if (version !== renderVersion) return;
      root.innerHTML = page;
    } catch (error) {
      if (version !== renderVersion) return;
      root.innerHTML = serviceErrorPage(
        error instanceof Error ? error.message : "Unable to load this page.",
      );
      attachInteractions();
      showPendingNotification();
      return;
    }
  } else if (currentRoute.startsWith("/signup") || currentRoute.startsWith("/signin")) {
    root.innerHTML = '<main class="auth-page"><section class="auth-main"><p>Checking your session…</p></section></main>';
    try {
      const user = await authService.currentUser();
      if (version !== renderVersion) return;
      if (user) {
        navigate(authReturnTo());
        return;
      }
      root.innerHTML = authPage(currentRoute.startsWith("/signup") ? "signup" : "signin");
    } catch (error) {
      if (version !== renderVersion) return;
      root.innerHTML = serviceErrorPage(
        error instanceof Error ? error.message : "Unable to restore your session.",
      );
      attachInteractions();
      return;
    }
  } else {
    root.innerHTML = landing();
    if (currentRoute === "features" || currentRoute === "how") {
      window.setTimeout(() => document.getElementById(currentRoute)?.scrollIntoView?.(), 0);
    }
  }
  if (version !== renderVersion) return;
  updateFormConstraints();
  if (renderedProject) renderProjectKey(renderedProject);
  attachInteractions();
  if (renderedSession) mountReplayPlayer(renderedSession);
  if (currentRoute === "/app" && renderedUser) {
    const heading = root.querySelector<HTMLElement>("[data-dashboard-greeting]");
    if (heading) stopGreetingUpdate = startDashboardGreeting(renderedUser.name, heading);
  }
  showPendingNotification();
}

window.addEventListener("hashchange", () => {
  closeSidebar();
  void render();
});
void render();
