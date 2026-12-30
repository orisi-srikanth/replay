import { updateThemeButton } from "./components/brand";
import { icon } from "./components/icons";
import { closeSidebar } from "./components/layout";
import { showDeleteProjectDialog, showProjectModal } from "./components/modals";
import type { InstallFramework } from "./install";
import { setAuthLoading } from "./pages/auth";
import { serviceErrorPage } from "./pages/overview";
import { authService, projectService, serviceMode } from "./services";
import { toggleTheme } from "./theme";
import {
  root,
  setMessage,
  setPendingNotification,
  showPendingNotification,
} from "./utils/dom";
import { authReturnTo, navigate, route } from "./utils/routing";

export function attachInteractions(onRender: () => Promise<void>): void {
  root?.querySelectorAll<HTMLButtonElement>("[data-create]").forEach((button) => {
    button.addEventListener("click", showProjectModal);
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-delete-project]").forEach((button) => {
    button.addEventListener("click", () => {
      const projectId = button.dataset.deleteProject;
      if (projectId) showDeleteProjectDialog(projectId);
    });
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-delete-session]").forEach((button) => {
    button.addEventListener("click", async () => {
      const sessionId = button.dataset.deleteSession;
      const projectId = button.dataset.projectId;
      if (!sessionId || !projectId) return;
      if (!window.confirm("Delete this recorded session and all of its replay events? This cannot be undone.")) {
        return;
      }
      button.disabled = true;
      try {
        await projectService.deleteSession(projectId, sessionId);
        setPendingNotification("Session deleted successfully.");
        if (route().split("?")[0].includes("/sessions/")) {
          navigate(`/projects/${encodeURIComponent(projectId)}/recordings`);
          return;
        }
        await onRender();
      } catch (error) {
        button.disabled = false;
        setPendingNotification(
          error instanceof Error ? error.message : "Unable to delete session.",
        );
        showPendingNotification();
      }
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
        attachInteractions(onRender);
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
    const originsField = form.elements.namedItem("allowedOrigins") as HTMLTextAreaElement | null;
    const allowedOrigins = originsField
      ? originsField.value
          .split(/[\n,]/)
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined;
    const projectId = decodeURIComponent(route().split("?")[0].split("/")[2] ?? "");
    try {
      await projectService.update(projectId, {
        name: name.value,
        url: url.value,
        ...(allowedOrigins && allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      });
      setPendingNotification("Project settings saved.");
      await onRender();
    } catch (error) {
      setMessage(
        message,
        error instanceof Error ? error.message : "Unable to save project settings.",
        "error",
      );
    }
  });
  root?.querySelector<HTMLFormElement>("[data-project-rules-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const message = form.querySelector<HTMLElement>(".rules-message");
    const enabled = (form.elements.namedItem("enabled") as HTMLInputElement).checked;
    const requireConsent = (form.elements.namedItem("requireConsent") as HTMLInputElement).checked;
    const phi = (form.elements.namedItem("phi") as HTMLInputElement).checked;
    const sampleRate = Number((form.elements.namedItem("sampleRate") as HTMLInputElement).value);
    const retentionDays = Number((form.elements.namedItem("retentionDays") as HTMLInputElement).value);
    const maskingMode = (form.elements.namedItem("maskingMode") as HTMLSelectElement).value as "strict" | "inputs" | "off";
    const parseLines = (name: string): string[] => {
      const field = form.elements.namedItem(name) as HTMLTextAreaElement | null;
      return field
        ? field.value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean)
        : [];
    };
    if (!Number.isInteger(sampleRate) || sampleRate < 0 || sampleRate > 100) {
      setMessage(message, "Sample rate must be a whole number between 0 and 100.", "error");
      return;
    }
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
      setMessage(message, "Retention days must be a whole number between 1 and 365.", "error");
      return;
    }
    const projectId = decodeURIComponent(route().split("?")[0].split("/")[2] ?? "");
    try {
      await projectService.update(projectId, {
        enabled,
        requireConsent,
        phi,
        sampleRate,
        retentionDays,
        maskingMode,
        maskSelectors: parseLines("maskSelectors"),
        blockSelectors: parseLines("blockSelectors"),
      });
      setPendingNotification("Recording rules saved.");
      await onRender();
    } catch (error) {
      setMessage(
        message,
        error instanceof Error ? error.message : "Unable to save recording rules.",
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
    void onRender();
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
  root?.querySelector<HTMLSelectElement>("[data-frustration-filter]")?.addEventListener("change", (event) => {
    const filter = event.currentTarget as HTMLSelectElement;
    const eventsList = filter.closest(".frustration-panel")?.querySelector("ul");
    if (!eventsList) return;
    const eventRows = Array.from(
      eventsList.querySelectorAll<HTMLLIElement>("[data-frustration-event]"),
    );
    let visibleCount = 0;
    eventRows.forEach((row) => {
      row.hidden = filter.value !== "all" && row.dataset.eventType !== filter.value;
      if (!row.hidden) visibleCount += 1;
    });
    const emptyState = eventsList.querySelector<HTMLLIElement>("[data-frustration-empty]");
    if (!emptyState) return;
    const isAllEvents = filter.value === "all";
    emptyState.hidden = isAllEvents ? eventRows.length > 0 : visibleCount > 0;
    emptyState.textContent = isAllEvents
      ? "No frustration events recorded for this session."
      : `No ${filter.value === "dead_click" ? "dead-click" : "rage-click"} events recorded for this session.`;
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
      await onRender();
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
