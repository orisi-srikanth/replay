import { ApiError } from "./api";
import { closeSidebar } from "./components/layout";
import { renderProjectKey } from "./components/project-cards";
import { mountReplayPlayer, stopReplayPlayer } from "./components/replay-player";
import { startDashboardGreeting } from "./greeting";
import { attachInteractions } from "./interactions";
import { authPage } from "./pages/auth";
import { landing } from "./pages/landing";
import { dashboard, projectsPage, serviceErrorPage, simpleAppPage } from "./pages/overview";
import {
  projectOverview,
  projectRecordings,
  projectSessionReplay,
  projectSettings,
} from "./pages/project-analytics";
import { projectDetails } from "./pages/project-detail";
import { authService, projectService } from "./services";
import "./styles.css";
import { initializeTheme } from "./theme";
import type { Project, SessionDetail, User } from "./types";
import { root, showPendingNotification, updateFormConstraints } from "./utils/dom";
import { authReturnTo, navigate, route } from "./utils/routing";

initializeTheme();

let renderVersion = 0;
let stopGreetingUpdate: (() => void) | null = null;

async function render(): Promise<void> {
  stopReplayPlayer();
  stopGreetingUpdate?.();
  stopGreetingUpdate = null;
  const version = ++renderVersion;
  const currentRoute = route().split("?")[0];
  let renderedProject: Project | null = null;
  let renderedSession: SessionDetail | null = null;
  let renderedUser: User | null = null;
  if (
    currentRoute.startsWith("/app") ||
    currentRoute === "/projects" ||
    currentRoute.startsWith("/projects/") ||
    currentRoute === "/settings" ||
    currentRoute === "/docs"
  ) {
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
      if (error instanceof ApiError && error.status === 401) {
        navigate(`/signin?returnTo=${encodeURIComponent(currentRoute)}`);
        return;
      }
      root.innerHTML = serviceErrorPage(
        error instanceof Error ? error.message : "Unable to load this page.",
      );
      attachInteractions(render);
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
    } catch {
      if (version !== renderVersion) return;
    }
    root.innerHTML = authPage(currentRoute.startsWith("/signup") ? "signup" : "signin");
  } else {
    root.innerHTML = landing();
    if (currentRoute === "features" || currentRoute === "how") {
      window.setTimeout(() => document.getElementById(currentRoute)?.scrollIntoView?.(), 0);
    }
  }
  if (version !== renderVersion) return;
  updateFormConstraints();
  if (renderedProject) renderProjectKey(renderedProject);
  attachInteractions(render);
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
