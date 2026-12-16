import { REPLAY_API_BASE_URL } from "../api";
import { createInstallSnippet } from "../install";
import { serviceMode } from "../services";
import type { Project } from "../types";
import { SDK_BUNDLE_URL, root } from "../utils/dom";
import { escapeHtml } from "../utils/format";
import { icon } from "./icons";

export function emptyProjects(): string {
  return `<div class="empty-projects"><div class="empty-illustration"><div class="empty-orbit empty-orbit-one"></div><div class="empty-orbit empty-orbit-two"></div><div class="empty-center">${icon("globe")}</div><span class="empty-spark spark-one">✦</span><span class="empty-spark spark-two">✧</span></div><h3>Your projects will live here</h3><p>Add the website you want to understand and manage your projects here.</p><button class="button button-primary" data-create>${icon("plus")} Create your first project</button></div>`;
}

export function projectRow(project: Project): string {
  return `<article class="project-row"><span class="project-logo">${icon("globe")}</span><span class="project-info"><b>${escapeHtml(project.name)}</b><small>${escapeHtml(project.url)}</small></span><span class="industry-chip">${escapeHtml(project.industry)}</span><span class="project-created">Created ${new Date(project.createdAt).toLocaleDateString()}</span><a class="button button-outline button-small project-dashboard-link" href="#/projects/${encodeURIComponent(project.id)}/dashboard">View Dashboard ${icon("arrow")}</a><a class="project-detail-link" href="#/projects/${encodeURIComponent(project.id)}" aria-label="View ${escapeHtml(project.name)} project details">${icon("arrow")}</a></article>`;
}

export function installSdkCard(project: Project): string {
  const bundleUrl = SDK_BUNDLE_URL;
  const projectKey = project.projectKey;
  const snippets = bundleUrl && projectKey
    ? {
        html: createInstallSnippet({
          framework: "html",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: REPLAY_API_BASE_URL,
        }),
        "react-vite": createInstallSnippet({
          framework: "react-vite",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: REPLAY_API_BASE_URL,
        }),
        nextjs: createInstallSnippet({
          framework: "nextjs",
          sdkUrl: bundleUrl,
          projectKey,
          apiBaseUrl: REPLAY_API_BASE_URL,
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

export function renderProjectKey(project: Project): void {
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
