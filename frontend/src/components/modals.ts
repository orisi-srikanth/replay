import { projectService, serviceMode } from "../services";
import {
  root,
  setMessage,
  setPendingNotification,
  updateFormConstraints,
} from "../utils/dom";
import { navigate } from "../utils/routing";
import { icon } from "./icons";

export function showProjectModal(): void {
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

export function showDeleteProjectDialog(projectId: string): void {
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
      setPendingNotification("Project deleted successfully.");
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
