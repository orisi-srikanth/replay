const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8090").replace(/\/+$/, "");
const TOKEN_KEY = "replay.jwt";
const BOOT_KEY = "replay.bootId";

let inFlightTokenRefresh: Promise<string | null> | null = null;

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string): void {
  if (typeof window !== "undefined") window.localStorage.setItem(TOKEN_KEY, token.trim());
}

export function setStoredBootId(bootId: string): void {
  if (typeof window !== "undefined") window.localStorage.setItem(BOOT_KEY, bootId.trim());
}

export function clearAuthToken(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(BOOT_KEY);
}

export async function fetchServerBootId(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch("/api/auth/boot", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { bootId?: string };
    return typeof data.bootId === "string" && data.bootId ? data.bootId : null;
  } catch {
    return null;
  }
}

export async function recordCurrentBootId(): Promise<void> {
  const bootId = await fetchServerBootId();
  if (bootId) setStoredBootId(bootId);
}

export async function isSessionFromPreviousBoot(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const token = getAuthToken();
  if (!token) return false;
  const serverBootId = await fetchServerBootId();
  if (!serverBootId) return false;
  const storedBootId = window.localStorage.getItem(BOOT_KEY);
  return storedBootId !== serverBootId;
}

async function fetchSessionToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (inFlightTokenRefresh) return inFlightTokenRefresh;
  inFlightTokenRefresh = (async () => {
    try {
      const res = await fetch("/api/auth/token", { cache: "no-store" });
      if (!res.ok) {
        clearAuthToken();
        return null;
      }
      const data = (await res.json()) as { token?: string; bootId?: string };
      if (!data.token) return null;
      setAuthToken(data.token);
      if (data.bootId) setStoredBootId(data.bootId);
      return data.token;
    } catch {
      return null;
    } finally {
      inFlightTokenRefresh = null;
    }
  })();
  return inFlightTokenRefresh;
}

async function apiFetch<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  let token = getAuthToken();
  if (!token && !retried) {
    token = await fetchSessionToken();
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 401 && !retried) {
    const refreshed = await fetchSessionToken();
    if (refreshed) return apiFetch<T>(path, init, true);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = text || res.statusText;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // keep raw text
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export type Role = "owner" | "admin" | "member" | "viewer";

export interface Me {
  id: string;
  org_id: string;
  org_name: string;
  org_created_at: string;
  full_name: string | null;
  email: string;
  role: Role;
  sso_subject: string | null;
}

export interface Member {
  id: string;
  email: string;
  role: Role;
  sso_subject: string | null;
}

export interface Project {
  id: number;
  org_id: number;
  name: string;
  project_key: string;
  industry: string | null;
  allowed_origins: string[];
  sample_rate: number;
  masking_mode: "strict" | "inputs" | "off";
  mask_selectors: string[];
  block_selectors: string[];
  phi: boolean;
  require_consent: boolean;
  retention_days: number;
  enabled: boolean;
  updated_at?: string;
}

export interface SavedSegment {
  id: string;
  project_id: number;
  name: string;
  filter: Record<string, unknown>;
  created_by: string | null;
}

export interface DeletionRequest {
  id: string;
  project_id: number;
  subject_type: string;
  subject_id: string;
  status: string;
  requested_at: string;
  completed_at: string | null;
}

export interface AuditLogEntry {
  id: string;
  org_id: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  target: string;
  meta: Record<string, unknown> | null;
  at: string;
}

export interface SessionSummary {
  project_id?: number;
  session_id: string;
  date: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  page_count: number;
  click_count: number;
  entry_url: string;
  exit_url: string;
  device_type: string;
  browser: string;
  os: string;
  country: string;
  rage_clicks: number;
  dead_clicks: number;
  error_clicks: number;
  error_count: number;
  quick_backs: number;
  excessive_scrolls: number;
  frustration: number;
  is_closed: number;
}

export interface DashboardResponse {
  kpis: {
    total_page_views: number;
    total_sessions: number;
    total_rage_clicks: number;
    total_dead_clicks: number;
    avg_scroll_depth: number | null;
  };
  trends: Array<{ date: string; sessions: number; views: number }>;
  top_pages: Array<{ url_path: string; views: number; sessions: number; rage_clicks: number; dead_clicks: number }>;
  range?: { from: string; to: string };
}

export interface SessionEvent {
  ts: string;
  page_seq: number;
  event_type: string;
  url_path: string;
  selector: string;
  element_text?: string;
  x: number;
  y: number;
  value?: number;
  props?: Record<string, string>;
  batch_seq: number;
  event_id: string;
}

export const replayApi = {
  signup: (full_name: string, email: string, password: string) =>
    apiFetch<{ token: string; expires_in: number; user: Me }>("/api/v1/auth/signup", {
      method: "POST",
      body: JSON.stringify({ full_name, email, password }),
    }),
  login: (email: string, password: string, remember = false) =>
    apiFetch<{ token: string; expires_in: number; user: Me }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, remember }),
    }),

  getMe: () => apiFetch<{ me: Me }>("/api/v1/me"),
  getOrgOverview: () =>
    apiFetch<{ total_projects: number; total_sessions: number; total_page_views: number }>(
      "/api/v1/org/overview",
    ),

  listProjects: () => apiFetch<{ projects: Project[] }>("/api/v1/projects"),
  getProject: (id: number) => apiFetch<{ project: Project }>(`/api/v1/projects/${id}`),
  createProject: (name: string, allowed_origins: string[], industry?: string) =>
    apiFetch<{ project: Project }>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify({ name, allowed_origins, industry }),
    }),
  updateProject: (id: number, body: Partial<Project>) =>
    apiFetch<{ project: Project }>(`/api/v1/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteProject: (id: number) =>
    apiFetch<void>(`/api/v1/projects/${id}`, { method: "DELETE" }),
  rotateKey: (id: number) =>
    apiFetch<{ key: { id: number; project_key: string; updated_at: string } }>(
      `/api/v1/projects/${id}/keys/rotate`,
      { method: "POST" },
    ),

  getDashboard: (id: number, from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    return apiFetch<DashboardResponse>(`/api/v1/projects/${id}/dashboard?${qs.toString()}`);
  },
  listSessions: (id: number, filters: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    return apiFetch<{
      sessions: SessionSummary[];
      next_cursor: string | null;
      has_more: boolean;
      range?: { from: string; to: string };
    }>(`/api/v1/projects/${id}/sessions?${qs.toString()}`);
  },
  getSession: (sessionId: string) =>
    apiFetch<{
      session: SessionSummary;
      pages: Array<{ page_seq: number; url_path: string; entered_at: string }>;
      insights: SessionEvent[];
    }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}`),
  getRecording: (sessionId: string) =>
    apiFetch<{
      session_id: string;
      mode: "compacted" | "raw";
      expires_in_seconds: number;
      chunks: Array<{ index: number; key: string; size: number; url: string }>;
    }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/recording`),
  getSessionEvents: (sessionId: string, limit = 1000, offset = 0) =>
    apiFetch<{ events: SessionEvent[] }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/events?limit=${limit}&offset=${offset}`,
    ),
  getHeatmaps: (id: number, url: string, device: string, type: "click" | "scroll", from?: string, to?: string) => {
    const qs = new URLSearchParams({ url, device, type });
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    return apiFetch<{
      type: "click" | "scroll";
      url: string;
      device: string;
      buckets: Array<Record<string, unknown>>;
      snapshot_ref?: { session_id: string; date: string } | null;
    }>(`/api/v1/projects/${id}/heatmaps?${qs.toString()}`);
  },
  getErrors: (id: number, from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    return apiFetch<{
      errors: Array<{
        message: string;
        occurrences: number;
        affected_sessions: number;
        first_seen: string;
        last_seen: string;
        sample_url: string;
      }>;
      range?: { from: string; to: string };
    }>(`/api/v1/projects/${id}/errors?${qs.toString()}`);
  },

  listSegments: (id: number) =>
    apiFetch<{ segments: SavedSegment[] }>(`/api/v1/projects/${id}/segments`),
  createSegment: (id: number, name: string, filter: Record<string, unknown>) =>
    apiFetch<{ segment: SavedSegment }>(`/api/v1/projects/${id}/segments`, {
      method: "POST",
      body: JSON.stringify({ name, filter }),
    }),

  listDeletions: (id: number) =>
    apiFetch<{ deletions: DeletionRequest[] }>(`/api/v1/projects/${id}/deletions`),
  deleteUser: (id: number, userId: string) =>
    apiFetch<{ request_id: number; status: string }>(
      `/api/v1/projects/${id}/users/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    ),

  listAuditLog: (limit = 50) =>
    apiFetch<{ entries: AuditLogEntry[] }>(`/api/v1/audit-log?limit=${limit}`),

  listMembers: () => apiFetch<{ members: Member[] }>("/api/v1/members"),
  addMember: (email: string, role: Role, sso_subject?: string) =>
    apiFetch<{ member: Member }>("/api/v1/members", {
      method: "POST",
      body: JSON.stringify({ email, role, sso_subject }),
    }),
  updateMemberRole: (userId: string, role: Role) =>
    apiFetch<{ member: Member }>(`/api/v1/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),
  removeMember: (userId: string) =>
    apiFetch<void>(`/api/v1/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
};
