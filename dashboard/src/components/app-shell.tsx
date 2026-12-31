"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { useEffect, useState, type ReactNode } from "react";
import { clearAuthToken, isSessionFromPreviousBoot, replayApi, type Me } from "@/lib/api";
import { Brand, ThemeToggle } from "./brand";
import { Icon } from "./icons";

export type GlobalTab = "overview" | "projects" | "settings" | "docs";
export type ProjectTab = "overview" | "sessions" | "heatmaps" | "errors" | "settings";

interface AppShellProps {
  projectId?: number;
  projectName?: string;
  activeTab?: GlobalTab | ProjectTab;
  breadcrumbLabel?: string;
  children: ReactNode;
}

export function AppShell({
  projectId,
  projectName,
  activeTab = "overview",
  breadcrumbLabel,
  children,
}: AppShellProps) {
  const router = useRouter();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      if (await isSessionFromPreviousBoot()) {
        clearAuthToken();
        void signOut({ redirect: false });
        if (active) router.replace("/signin");
        return;
      }
      replayApi.getMe()
        .then((res) => { if (active) setMe(res.me); })
        .catch(() => {});
    })();
    return () => { active = false; };
  }, [router]);

  const handleSignOut = async () => {
    clearAuthToken();
    await signOut({ callbackUrl: "/" });
  };

  const displayName = me?.full_name?.trim() || me?.org_name || "Account";
  const subtitle = me?.email || me?.org_name || "";
  const initial = (displayName.charAt(0) || me?.email?.charAt(0) || "A").toUpperCase();

  const base = projectId ? `/projects/${projectId}` : "";
  const projectNav: Array<{ key: ProjectTab; label: string; icon: string; href: string }> = projectId
    ? [
        { key: "overview", label: "Overview", icon: "grid", href: base },
        { key: "sessions", label: "Sessions", icon: "replay", href: `${base}/sessions` },
        { key: "heatmaps", label: "Heatmaps", icon: "heat", href: `${base}/heatmaps` },
        { key: "errors", label: "Errors", icon: "error", href: `${base}/errors` },
        { key: "settings", label: "Settings", icon: "settings", href: `${base}/settings` },
      ]
    : [];

  const title = breadcrumbLabel ?? (
    activeTab.charAt(0).toUpperCase() + activeTab.slice(1)
  );

  return (
    <div className={`app-shell${projectId ? " project-app-shell" : ""}`}>
      <aside className={`sidebar${projectId ? " project-sidebar" : ""}${sidebarOpen ? " sidebar-open" : ""}`} id="sidebar">
        <div className="sidebar-brand"><Brand /></div>

        {projectId ? (
          <>
            <Link className="project-sidebar-back" href="/" onClick={() => setSidebarOpen(false)}>
              ← All projects
            </Link>
            <div className="project-sidebar-name">
              <span className="project-logo"><Icon name="globe" /></span>
              <span>{projectName ?? `Project #${projectId}`}</span>
            </div>
            <nav className="side-nav project-side-nav" aria-label="Project navigation">
              {projectNav.map((item) => (
                <Link
                  key={item.key}
                  href={item.href}
                  className={activeTab === item.key ? "active" : ""}
                  onClick={() => setSidebarOpen(false)}
                >
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </Link>
              ))}
            </nav>
          </>
        ) : (
          <>
            <nav className="side-nav">
              <Link href="/" className={activeTab === "overview" ? "active" : ""} onClick={() => setSidebarOpen(false)}>
                <Icon name="grid" /><span>Overview</span>
              </Link>
              <Link href="/projects" className={activeTab === "projects" ? "active" : ""} onClick={() => setSidebarOpen(false)}>
                <Icon name="folder" /><span>Projects</span>
              </Link>
            </nav>
            <div className="side-label">PREFERENCES</div>
            <nav className="side-nav">
              <Link href="/settings" className={activeTab === "settings" ? "active" : ""} onClick={() => setSidebarOpen(false)}>
                <Icon name="settings" /><span>Settings</span>
              </Link>
              <Link href="/docs" className={activeTab === "docs" ? "active" : ""} onClick={() => setSidebarOpen(false)}>
                <Icon name="book" /><span>Documentation</span><Icon name="arrow" className="side-external" />
              </Link>
            </nav>
          </>
        )}

        <div className="sidebar-bottom">
          {!projectId && (
            <div className="help-card">
              <span className="help-icon">✦</span>
              <b>Need a hand?</b>
              <p>We&apos;re here to help you get started.</p>
              <Link href="/docs">Visit documentation <Icon name="arrow" /></Link>
            </div>
          )}
          <button className="user-menu" type="button" onClick={() => void handleSignOut()} title="Sign out">
            <span className="user-avatar">{initial}</span>
            <span>
              <b>{displayName}</b>
              <small>{subtitle}</small>
            </span>
            <Icon name="logout" className="logout-icon" />
          </button>
        </div>
      </aside>

      <div
        className={`mobile-sidebar-overlay${sidebarOpen ? " visible" : ""}`}
        onClick={() => setSidebarOpen(false)}
      />

      <main className="app-content">
        <header className="app-topbar">
          <button
            className="icon-button mobile-side-menu"
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label="Open menu"
          >
            <Icon name="menu" />
          </button>
          <div className="breadcrumbs">
            {projectId ? (
              <>
                <Link href="/projects">{projectName ?? `Project #${projectId}`}</Link>
                <span> / </span>
                <b>{title}</b>
              </>
            ) : (
              <b>{title}</b>
            )}
          </div>
          <div className="topbar-right">
            <ThemeToggle />
            <span className="topbar-avatar">{initial}</span>
          </div>
        </header>

        <div className="dashboard-page">
          {children}
        </div>
      </main>
    </div>
  );
}
