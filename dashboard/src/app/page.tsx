"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Brand, ThemeToggle } from "@/components/brand";
import { CreateProjectModal } from "@/components/create-project-modal";
import { Icon } from "@/components/icons";
import {
  clearAuthToken,
  getAuthToken,
  isSessionFromPreviousBoot,
  replayApi,
  setAuthToken,
  setStoredBootId,
  type Me,
  type Project,
} from "@/lib/api";

const FEATURES = [
  ["replay", "Session replay", "Watch real journeys unfold and see every interaction in context."],
  ["heat", "Heatmaps", "Reveal where visitors click, scroll, and focus their attention."],
  ["analytics", "Behaviour analytics", "Turn patterns across sessions into a clearer product picture."],
  ["rage", "Rage click detection", "Spot moments of frustration before they become lost customers."],
  ["dead", "Dead click detection", "Find elements visitors expect to work—but don't."],
  ["error", "Error monitoring", "Connect technical errors to the experiences they disrupt."],
  ["insights", "Session insights", "Surface meaningful moments without combing through every replay."],
  ["shield", "Privacy-first recording", "Build understanding with thoughtful masking and privacy controls."],
] as const;

function getGreeting(name: string): string {
  const hour = new Date().getHours();
  const salutation = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const first = name.trim().split(/\s+/)[0] || "there";
  return `${salutation}, ${first}`;
}

function formatToday(): string {
  return new Date()
    .toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    .toUpperCase();
}

export default function HomePage() {
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [overview, setOverview] = useState<{ total_projects: number; total_sessions: number; total_page_views: number } | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspace = async () => {
    setError(null);
    const [meRes, projRes, ovRes] = await Promise.all([
      replayApi.getMe(),
      replayApi.listProjects(),
      replayApi.getOrgOverview().catch(() => null),
    ]);
    setMe(meRes.me);
    setProjects(projRes.projects);
    if (ovRes) setOverview(ovRes);
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (getAuthToken()) {
          if (await isSessionFromPreviousBoot()) {
            clearAuthToken();
            void signOut({ redirect: false });
            if (active) {
              setAuthenticated(false);
              router.replace("/signin");
            }
            return;
          }
          try {
            await loadWorkspace();
            if (active) setAuthenticated(true);
            return;
          } catch {
            clearAuthToken();
          }
        }
        const res = await fetch("/api/auth/token", { cache: "no-store" });
        if (!res.ok) {
          clearAuthToken();
          if (active) setAuthenticated(false);
          return;
        }
        const data = (await res.json()) as { token: string; bootId?: string };
        setAuthToken(data.token);
        if (data.bootId) setStoredBootId(data.bootId);
        if (active) setAuthenticated(true);
        await loadWorkspace();
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load workspace");
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const canManage = me?.role === "admin" || me?.role === "owner";

  // Signed-in Overview Dashboard (exact Brightcone Replay layout wired to real DBs!)
  if (authenticated) {
    const displayName = me?.full_name?.trim() || me?.email?.split("@")[0] || "there";
    const totalProjects = overview?.total_projects ?? projects.length;
    const totalSessions = overview?.total_sessions ?? 0;
    const totalViews = overview?.total_page_views ?? 0;

    return (
      <AppShell activeTab="overview" breadcrumbLabel="Overview">
        <div className="page-heading">
          <div>
            <span className="eyebrow">{formatToday()}</span>
            <h1>{getGreeting(displayName)} <span>✦</span></h1>
            <p>Here&apos;s what&apos;s happening with your projects today.</p>
          </div>
          {canManage && (
            <button type="button" className="button button-primary" onClick={() => setModalOpen(true)}>
              <Icon name="plus" /> Create project
            </button>
          )}
        </div>

        {error && <div className="form-message error" role="alert">{error}</div>}

        <section className="metric-grid">
          <article className="metric-card">
            <div className="metric-label"><Icon name="folder" /><span>Total projects</span></div>
            <strong>{totalProjects}</strong>
            <span>{totalProjects === 1 ? "Your active project" : "Your active projects"}</span>
          </article>

          <article className={`metric-card${totalSessions === 0 ? " muted-metric" : ""}`}>
            <div className="metric-label">
              <Icon name="replay" />
              <span>Total sessions</span>
              <span className="info-dot" title="Aggregated across the last 7 days from ClickHouse">i</span>
            </div>
            <strong>{totalSessions === 0 ? "—" : totalSessions.toLocaleString()}</strong>
            <span>{totalSessions === 0 ? "No session data yet" : "Last 7 days"}</span>
          </article>

          <article className={`metric-card${totalViews === 0 ? " muted-metric" : ""}`}>
            <div className="metric-label">
              <Icon name="analytics" />
              <span>Total page views</span>
              <span className="info-dot" title="Aggregated across the last 7 days from ClickHouse">i</span>
            </div>
            <strong>{totalViews === 0 ? "—" : totalViews.toLocaleString()}</strong>
            <span>{totalViews === 0 ? "No page-view data yet" : "Last 7 days"}</span>
          </article>
        </section>

        <section className="projects-panel">
          <div className="panel-heading">
            <div>
              <h2>Recent projects</h2>
              <p>Your websites, all in one place.</p>
            </div>
            {canManage && (
              <button
                type="button"
                className="button button-quiet button-small"
                style={{ border: "1px solid var(--border)", color: "var(--text-primary)" }}
                onClick={() => setModalOpen(true)}
              >
                <Icon name="plus" /> Add project
              </button>
            )}
          </div>

          {projects.length === 0 ? (
            <div className="empty-projects">
              <div className="empty-illustration">
                <span className="empty-orbit" />
                <span className="empty-orbit empty-orbit-two" />
                <span className="empty-center"><Icon name="globe" /></span>
                <span className="empty-spark spark-one">✦</span>
                <span className="empty-spark spark-two">·</span>
              </div>
              <h3>No projects yet</h3>
              <p>Add your first website to generate a project key and start recording sessions.</p>
            </div>
          ) : (
            <div className="project-list">
              {projects.slice(0, 6).map((p) => (
                <div key={p.id} className="project-row">
                  <span className="project-logo"><Icon name="globe" /></span>
                  <div className="project-info">
                    <b>{p.name}</b>
                    <small>{p.allowed_origins?.[0] || p.project_key}</small>
                  </div>
                  <span className="industry-chip">{p.industry || (p.enabled ? "Active" : "Paused")}</span>
                  <span className="project-created">
                    {p.updated_at ? `Updated ${new Date(p.updated_at).toLocaleDateString()}` : `${p.sample_rate}% sample`}
                  </span>
                  <Link
                    href={`/projects/${p.id}`}
                    className="button button-quiet button-small"
                    style={{ border: "1px solid var(--border)", color: "var(--text-primary)", minHeight: "34px" }}
                  >
                    View Dashboard <Icon name="arrow" />
                  </Link>
                </div>
              ))}
              {projects.length > 6 && (
                <Link className="view-all" href="/projects">
                  View all projects <Icon name="arrow" />
                </Link>
              )}
            </div>
          )}
        </section>

        <CreateProjectModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          onCreated={() => void loadWorkspace()}
        />
      </AppShell>
    );
  }

  // Public Marketing Landing Page
  return (
    <main className="landing">
      <nav className="site-nav wrap">
        <Brand />
        <button
          className="mobile-menu icon-button"
          type="button"
          onClick={() => setNavOpen((v) => !v)}
          aria-label="Toggle navigation"
        >
          <Icon name="menu" />
        </button>
        <div className={`nav-links${navOpen ? " open" : ""}`} id="nav-links">
          <a href="#features">Product</a>
          <a href="#features">Features</a>
          <a href="#how">Documentation</a>
        </div>
        <div className="nav-actions">
          <ThemeToggle />
          <Link className="nav-signin" href="/signin">Sign in</Link>
          <Link className="button button-dark button-small" href="/signup">
            Get started <Icon name="arrow" />
          </Link>
        </div>
      </nav>

      <section className="hero wrap">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="pulse-dot" /> A clearer view of your product
          </div>
          <h1>
            Understand every interaction.
            <br />
            <span>Improve every experience.</span>
          </h1>
          <p className="hero-description">
            Replay user sessions, discover friction points and understand how visitors interact with
            your website — all through one lightweight integration.
          </p>
          <div className="hero-actions">
            <Link className="button button-primary" href="/signup">
              {checking ? "Loading..." : "Get started free"} <Icon name="arrow" />
            </Link>
            <a className="button button-quiet" href="#features">
              Explore features <span className="play-icon">↓</span>
            </a>
          </div>
          <div className="hero-note">
            <Icon name="shield" /> Privacy-conscious by design <span className="note-divider" /> Built for product teams
          </div>
        </div>

        <div className="hero-visual" aria-label="Illustrative Brightcone analytics dashboard preview">
          <div className="visual-glow" />
          <div className="dashboard-preview">
            <div className="preview-top">
              <div className="preview-brand"><Brand /></div>
              <span className="live-pill"><i /> Product preview</span>
            </div>
            <div className="preview-heading">
              <div>
                <small>ILLUSTRATIVE DASHBOARD</small>
                <h3>Good morning, Alex <span>✦</span></h3>
              </div>
              <span className="avatar">A</span>
            </div>
            <div className="preview-stats">
              <div>
                <span>Sessions</span>
                <strong>12,486</strong>
                <small className="stat-positive">↗ 18.6%</small>
              </div>
              <div>
                <span>Avg. duration</span>
                <strong>2m 48s</strong>
                <small className="stat-positive">↗ 4.2%</small>
              </div>
            </div>
            <div className="chart-card">
              <div className="chart-title">
                <strong>Session activity</strong>
                <span>Last 7 days⌄</span>
              </div>
              <div className="chart-grid">
                <span>4k</span><span>3k</span><span>2k</span><span>1k</span>
                <svg viewBox="0 0 420 125" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0" stopColor="#7b73f4" stopOpacity=".25" />
                      <stop offset="1" stopColor="#7b73f4" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <path d="M0 94 C28 91 35 65 65 73 S96 94 120 62 S163 69 190 44 S225 68 252 54 S280 60 308 31 S340 44 365 22 S393 34 420 8 V125 H0Z" fill="url(#chartFill)" />
                  <path d="M0 94 C28 91 35 65 65 73 S96 94 120 62 S163 69 190 44 S225 68 252 54 S280 60 308 31 S340 44 365 22 S393 34 420 8" fill="none" stroke="#766df1" strokeWidth="2.5" />
                </svg>
              </div>
              <div className="chart-days">
                <span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>
              </div>
            </div>
            <div className="preview-bottom">
              <div>
                <span className="mini-icon"><Icon name="replay" /></span>
                <span>
                  <b>Replay with context</b>
                  <small>See the whole story</small>
                </span>
              </div>
              <div className="mini-avatars"><i>J</i><i>M</i><i>+</i></div>
            </div>
          </div>
          <div className="floating-chip chip-one">
            <Icon name="rage" />
            <span><b>Rage clicks</b><small>3.2% of sessions</small></span>
            <strong>↓ 12%</strong>
          </div>
          <div className="floating-chip chip-two">
            <Icon name="shield" />
            <span><b>Privacy protected</b><small>Data stays yours</small></span>
          </div>
        </div>
      </section>

      <section className="trust-strip wrap">
        <p>BUILT FOR TEAMS WHO CARE ABOUT THE DETAILS</p>
        <div className="trust-items">
          <span>✳ Product teams</span>
          <span>⌘ Engineering</span>
          <span>◈ Design</span>
          <span>↗ Growth</span>
        </div>
      </section>

      <section className="section features-section" id="features">
        <div className="wrap">
          <div className="section-heading">
            <span className="eyebrow">SEE THE FULL PICTURE</span>
            <h2>Every signal, one clearer story.</h2>
            <p>The tools to understand what people do—and what they need next.</p>
          </div>
          <div className="feature-grid">
            {FEATURES.map(([symbol, title, description], index) => (
              <article key={title} className="feature-card">
                <div className={`feature-icon feature-tone-${index % 4}`}>
                  <Icon name={symbol} />
                </div>
                <h3>{title}</h3>
                <p>{description}</p>
                <Link href="/signup" aria-label={`Learn about ${title}`}>
                  <Icon name="arrow" />
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section how-section" id="how">
        <div className="wrap how-layout">
          <div className="how-copy">
            <span className="eyebrow">SIMPLE BY DESIGN</span>
            <h2>From first visit to<br />meaningful insight.</h2>
            <p>Get a useful view of your customer experience without a complicated setup or a mountain of dashboards.</p>
            <Link className="text-link" href="/signup">
              Get started in minutes <Icon name="arrow" />
            </Link>
          </div>
          <div className="steps">
            <article><div className="step-number">01</div><div><h3>Add your website</h3><p>Create a project and configure origins, sampling, and privacy rules.</p></div></article>
            <article><div className="step-number">02</div><div><h3>Connect your app</h3><p>Install the lightweight SDK script tag with your project key.</p></div></article>
            <article><div className="step-number">03</div><div><h3>See the experience</h3><p>Explore replays, heatmaps, errors, and frustration signals in real time.</p></div></article>
          </div>
        </div>
      </section>

      <section className="section why-section">
        <div className="wrap why-card">
          <div className="why-copy">
            <span className="eyebrow">WHY BRIGHTCONE</span>
            <h2>Less guessing.<br /><span>More understanding.</span></h2>
            <p>Bring product, design, and engineering closer to the real customer experience. Brightcone makes the invisible moments visible.</p>
            <Link className="button button-white" href="/signup">
              Explore Brightcone <Icon name="arrow" />
            </Link>
          </div>
          <div className="why-orbit">
            <div className="orbit-ring ring-a" />
            <div className="orbit-ring ring-b" />
            <div className="orbit-center">
              <span className="brand-mark"><span /><span /><span /></span>
            </div>
            <span className="orbit-node node-a"><Icon name="replay" /></span>
            <span className="orbit-node node-b"><Icon name="analytics" /></span>
            <span className="orbit-node node-c"><Icon name="heat" /></span>
            <span className="orbit-node node-d"><Icon name="shield" /></span>
          </div>
        </div>
      </section>

      <section className="section security-section">
        <div className="wrap security-layout">
          <div className="security-icon"><Icon name="shield" /></div>
          <div>
            <span className="eyebrow">PRIVACY &amp; SECURITY</span>
            <h2>Respect for people.<br />Clarity for your team.</h2>
            <p>Privacy shouldn&apos;t be an afterthought. Thoughtful controls help you understand user experiences while keeping sensitive information protected.</p>
            <div className="security-points">
              <span><Icon name="check" /> Privacy-conscious controls</span>
              <span><Icon name="check" /> Input masking by default</span>
              <span><Icon name="check" /> Built with care</span>
            </div>
          </div>
          <div className="security-card">
            <div className="secure-mark"><Icon name="lock" /></div>
            <b>Your users, respected.</b>
            <p>Visibility into experiences doesn&apos;t mean compromising on privacy.</p>
            <div className="secure-line"><span /></div>
            <small>PRIVACY-FIRST APPROACH</small>
          </div>
        </div>
      </section>

      <section className="section cta-section">
        <div className="wrap cta-card">
          <div className="cta-orb" />
          <span className="eyebrow">YOUR NEXT INSIGHT IS CLOSER</span>
          <h2>Make every experience<br />feel a little more human.</h2>
          <p>Start seeing your product through your customers&apos; eyes.</p>
          <Link className="button button-white" href="/signup">
            Get started free <Icon name="arrow" />
          </Link>
        </div>
      </section>

      <footer className="site-footer">
        <div className="wrap footer-main">
          <Brand />
          <p>Understand the moments that matter.</p>
          <div className="footer-links">
            <a href="#features">Product</a>
            <a href="#features">Features</a>
            <a href="#how">Documentation</a>
            <Link href="/signin">Sign in</Link>
          </div>
        </div>
        <div className="wrap footer-bottom">
          <span>© 2026 Brightcone.ai. Built for better experiences.</span>
          <span>Thoughtful insights. Respectful by design.</span>
        </div>
      </footer>
    </main>
  );
}
