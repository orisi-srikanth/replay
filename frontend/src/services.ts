import { API_BASE_URL, ApiError, apiRequest } from "./api";
import type {
  Project,
  ProjectAnalytics,
  ProjectInput,
  ProjectKeyStatus,
  SessionDetail,
  SessionSummary,
  User,
} from "./types";

const USER_KEY = "brightcone.mock.user";
const PROJECTS_KEY = "brightcone.mock.projects";
const configuredMode = import.meta.env.VITE_API_MODE;

if (configuredMode && configuredMode !== "api" && configuredMode !== "mock") {
  throw new Error('VITE_API_MODE must be either "api" or "mock".');
}

export const serviceMode =
  configuredMode ?? (import.meta.env.MODE === "test" ? "mock" : "api");

interface ApiUser {
  id: string;
  full_name: string;
  email: string;
}

interface ApiTokenResponse {
  access_token: string;
  expires_in: number;
  user: ApiUser;
}

interface ApiProject {
  id: string;
  website_name: string;
  website_url: string;
  industry: string;
  created_at: string;
  is_active: boolean;
  project_key_prefix: string;
  key_rotated_at: string | null;
  project_key?: string;
}

interface ApiProjectKeyStatus {
  project_id: string;
  key_prefix: string;
  is_active: boolean;
  key_rotated_at: string | null;
  key_available: boolean;
  message: string;
  project_key?: string | null;
}

interface StoredAccount extends User {
  password: string;
}

export interface AuthAdapter {
  signUp(name: string, email: string, password: string): Promise<void>;
  signIn(email: string, password: string, remember?: boolean): Promise<User>;
  signOut(): Promise<void>;
  currentUser(): Promise<User | null>;
  getMe(): Promise<User | null>;
  getAccessToken(): Promise<string | null>;
}

export interface ProjectAdapter {
  list(): Promise<Project[]>;
  create(input: ProjectInput): Promise<Project>;
  get(id: string): Promise<Project | null>;
  update(id: string, input: Partial<ProjectInput>): Promise<Project>;
  delete(id: string): Promise<void>;
  getKeyStatus(id: string): Promise<ProjectKeyStatus>;
  rotateKey(id: string): Promise<Project>;
  analytics(id: string): Promise<ProjectAnalytics>;
  sessions(id: string): Promise<SessionSummary[]>;
  session(id: string, sessionId: string): Promise<SessionDetail>;
  clearEphemeralKeys(): void;
}

class MockAuthAdapter implements AuthAdapter {
  private accounts: StoredAccount[] = [];

  async signUp(name: string, email: string, password: string): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    if (this.accounts.some((account) => account.email === normalizedEmail)) {
      throw new Error("An account with this email already exists.");
    }
    this.accounts.push({ name: name.trim(), email: normalizedEmail, password });
  }

  async signIn(email: string, password: string, remember = false): Promise<User> {
    const normalizedEmail = email.trim().toLowerCase();
    const account = this.accounts.find(
      (item) => item.email === normalizedEmail && item.password === password,
    );
    if (!account) {
      throw new Error("Email or password is incorrect. Create an account first if you are new.");
    }
    const user = { name: account.name, email: account.email };
    sessionStorage.removeItem(USER_KEY);
    localStorage.removeItem(USER_KEY);
    (remember ? localStorage : sessionStorage).setItem(USER_KEY, JSON.stringify(user));
    return user;
  }

  async signOut(): Promise<void> {
    sessionStorage.removeItem(USER_KEY);
    localStorage.removeItem(USER_KEY);
  }

  async currentUser(): Promise<User | null> {
    return this.readUser();
  }

  async getMe(): Promise<User | null> {
    return this.readUser();
  }

  async getAccessToken(): Promise<string | null> {
    return null;
  }

  private readUser(): User | null {
    const stored = sessionStorage.getItem(USER_KEY) ?? localStorage.getItem(USER_KEY);
    if (!stored) return null;
    try {
      return JSON.parse(stored) as User;
    } catch {
      sessionStorage.removeItem(USER_KEY);
      localStorage.removeItem(USER_KEY);
      return null;
    }
  }
}

export class ApiAuthAdapter implements AuthAdapter {
  private user: User | null = null;
  private accessToken: string | null = null;
  private expiresAt = 0;
  private refreshPromise: Promise<User | null> | null = null;
  private refreshRejected = false;

  async signUp(name: string, email: string, password: string): Promise<void> {
    await apiRequest<ApiUser>("/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        full_name: name.trim(),
        email: email.trim().toLowerCase(),
        password,
      }),
    });
  }

  async signIn(email: string, password: string, remember = false): Promise<User> {
    const session = await apiRequest<ApiTokenResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        password,
        remember_me: remember,
      }),
    });
    return this.setSession(session);
  }

  async signOut(): Promise<void> {
    let token: string | null;
    try {
      token = await this.getAccessToken();
    } catch (error) {
      this.clearSession();
      throw error;
    }

    try {
      if (token) {
        await apiRequest<void>("/auth/logout", { method: "POST" }, token);
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        this.clearSession();
        throw error;
      }
      const refreshedToken = await this.refreshAccessToken();
      if (refreshedToken) {
        await apiRequest<void>(
          "/auth/logout",
          { method: "POST" },
          refreshedToken,
        );
      }
    } finally {
      this.clearSession();
    }
  }

  async currentUser(): Promise<User | null> {
    if (this.hasValidAccessToken()) return this.user;
    if (this.refreshRejected) return null;
    return this.refreshSession();
  }

  async getMe(): Promise<User | null> {
    if (!this.hasValidAccessToken()) {
      if (this.refreshRejected) return null;
      return this.refreshSession();
    }
    const token = this.accessToken;
    if (!token) return null;
    try {
      const user = await apiRequest<ApiUser>("/auth/me", {}, token);
      this.user = this.mapUser(user);
      return this.user;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      return this.refreshSession();
    }
  }

  async getAccessToken(): Promise<string | null> {
    if (this.hasValidAccessToken()) return this.accessToken;
    if (this.refreshRejected) return null;
    const user = await this.refreshSession();
    return user ? this.accessToken : null;
  }

  async refreshAccessToken(): Promise<string | null> {
    if (this.refreshRejected) return null;
    const user = await this.refreshSession();
    return user ? this.accessToken : null;
  }

  private async refreshSession(): Promise<User | null> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.fetchRefreshSession();
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async fetchRefreshSession(): Promise<User | null> {
    try {
      const session = await apiRequest<ApiTokenResponse>("/auth/refresh", {
        method: "POST",
      });
      this.setSession(session);
      const profile = await apiRequest<ApiUser>(
        "/auth/me",
        {},
        session.access_token,
      );
      this.user = this.mapUser(profile);
      return this.user;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.clearSession();
        this.refreshRejected = true;
        return null;
      }
      throw error;
    }
  }

  private setSession(session: ApiTokenResponse): User {
    this.accessToken = session.access_token;
    this.expiresAt = Date.now() + session.expires_in * 1000;
    this.user = this.mapUser(session.user);
    this.refreshRejected = false;
    return this.user;
  }

  private mapUser(user: ApiUser): User {
    return {
      id: user.id,
      name: user.full_name,
      email: user.email,
    };
  }

  private hasValidAccessToken(): boolean {
    return Boolean(
      this.accessToken &&
        this.user &&
        Date.now() < this.expiresAt - 30_000,
    );
  }

  private clearSession(): void {
    this.user = null;
    this.accessToken = null;
    this.expiresAt = 0;
  }
}

class MockProjectAdapter implements ProjectAdapter {
  async list(): Promise<Project[]> {
    return this.readProjects();
  }

  async create(input: ProjectInput): Promise<Project> {
    const project: Project = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      url: input.url.trim(),
      industry: input.industry,
      createdAt: new Date().toISOString(),
    };
    const projects = this.readProjects();
    projects.unshift(project);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
    return project;
  }

  async get(id: string): Promise<Project | null> {
    return this.readProjects().find((project) => project.id === id) ?? null;
  }

  async update(id: string, input: Partial<ProjectInput>): Promise<Project> {
    const projects = this.readProjects();
    const index = projects.findIndex((project) => project.id === id);
    if (index < 0) throw new Error("Project not found.");
    const project = { ...projects[index], ...input };
    projects[index] = project;
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
    return project;
  }

  async delete(id: string): Promise<void> {
    const projects = this.readProjects();
    const filtered = projects.filter((project) => project.id !== id);
    if (filtered.length === projects.length) throw new Error("Project not found.");
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(filtered));
  }

  async getKeyStatus(id: string): Promise<ProjectKeyStatus> {
    const project = await this.get(id);
    if (!project) throw new Error("Project not found.");
    return {
      projectId: project.id,
      keyPrefix: "",
      isActive: true,
      keyRotatedAt: null,
      keyAvailable: false,
      message: "Project keys are not generated in mock mode.",
    };
  }

  async analytics(_id: string): Promise<ProjectAnalytics> {
    throw new ApiError("Project analytics require a connected backend.", 501);
  }

  async sessions(_id: string): Promise<SessionSummary[]> {
    return [];
  }

  async session(): Promise<SessionDetail> {
    throw new ApiError("Session replay is unavailable in preview mode.", 501);
  }

  async rotateKey(): Promise<Project> {
    throw new ApiError("Project-key rotation is unavailable for this project.", 501);
  }

  clearEphemeralKeys(): void {}

  private readProjects(): Project[] {
    let value: unknown;
    try {
      value = JSON.parse(localStorage.getItem(PROJECTS_KEY) ?? "[]");
    } catch {
      throw new Error("Saved preview projects could not be read from browser storage.");
    }
    if (!Array.isArray(value)) {
      throw new Error("Saved preview projects have an invalid format.");
    }
    return value.map((project): Project => {
      if (
        typeof project !== "object" ||
        project === null ||
        typeof project.id !== "string" ||
        typeof project.name !== "string" ||
        typeof project.url !== "string" ||
        typeof project.industry !== "string" ||
        typeof project.createdAt !== "string"
      ) {
        throw new Error("Saved preview projects contain invalid project data.");
      }
      return project;
    });
  }
}

export class ApiProjectAdapter implements ProjectAdapter {
  private readonly issuedKeys = new Map<string, string>();

  constructor(private readonly auth: ApiAuthAdapter) {}

  async list(): Promise<Project[]> {
    const projects = await this.authorizedRequest<ApiProject[]>("/projects");
    return projects.map((project) => this.mapProject(project));
  }

  async create(input: ProjectInput): Promise<Project> {
    const project = await this.authorizedRequest<ApiProject & { project_key: string }>(
      "/projects",
      {
        method: "POST",
        body: JSON.stringify({
          website_name: input.name.trim(),
          website_url: input.url.trim(),
          industry: input.industry,
        }),
      },
    );
    this.issuedKeys.set(project.id, project.project_key);
    return this.mapProject(project, project.project_key);
  }

  async get(id: string): Promise<Project | null> {
    let project: ApiProject;
    try {
      project = await this.authorizedRequest<ApiProject>(
        `/projects/${encodeURIComponent(id)}`,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
    return this.mapProject(project, this.issuedKeys.get(id));
  }

  async update(id: string, input: Partial<ProjectInput>): Promise<Project> {
    const body: Record<string, string> = {};
    if (input.name !== undefined) body.website_name = input.name.trim();
    if (input.url !== undefined) body.website_url = input.url.trim();
    if (input.industry !== undefined) body.industry = input.industry;
    const project = await this.authorizedRequest<ApiProject>(
      `/projects/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
    return this.mapProject(project, this.issuedKeys.get(id));
  }

  async delete(id: string): Promise<void> {
    await this.authorizedRequest<void>(`/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    this.issuedKeys.delete(id);
  }

  async getKeyStatus(id: string): Promise<ProjectKeyStatus> {
    const status = await this.authorizedRequest<ApiProjectKeyStatus>(
      `/projects/${encodeURIComponent(id)}/key`,
    );
    return {
      projectId: status.project_id,
      keyPrefix: status.key_prefix,
      isActive: status.is_active,
      keyRotatedAt: status.key_rotated_at,
      keyAvailable: status.key_available,
      message: status.message,
      projectKey: status.project_key ?? undefined,
    };
  }

  async rotateKey(id: string): Promise<Project> {
    const project = await this.authorizedRequest<ApiProject & { project_key: string }>(
      `/projects/${encodeURIComponent(id)}/key/rotate`,
      { method: "POST" },
    );
    this.issuedKeys.set(project.id, project.project_key);
    return this.mapProject(project, project.project_key);
  }

  async analytics(id: string): Promise<ProjectAnalytics> {
    return this.authorizedRequest<ProjectAnalytics>(
      `/projects/${encodeURIComponent(id)}/analytics`,
    );
  }

  async sessions(id: string): Promise<SessionSummary[]> {
    return this.authorizedRequest<SessionSummary[]>(
      `/projects/${encodeURIComponent(id)}/sessions`,
    );
  }

  async session(id: string, sessionId: string): Promise<SessionDetail> {
    const path = `/projects/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`;
    const pageSize = 1000;
    const firstPage = await this.authorizedRequest<SessionDetail>(
      `${path}?limit=${pageSize}&offset=0`,
    );
    const events = [...firstPage.events];
    let offset = firstPage.events.length;
    let hasMore = firstPage.has_more_events;
    while (hasMore) {
      const page = await this.authorizedRequest<SessionDetail>(
        `${path}?limit=${pageSize}&offset=${offset}`,
      );
      if (page.session_id !== firstPage.session_id) {
        throw new Error("The replay API returned events for a different session.");
      }
      if (page.events.length === 0) {
        throw new Error("The replay API reported more events but returned an empty page.");
      }
      events.push(...page.events);
      offset += page.events.length;
      hasMore = page.has_more_events;
    }
    return { ...firstPage, events, has_more_events: false };
  }

  clearEphemeralKeys(): void {
    this.issuedKeys.clear();
  }

  private async authorizedRequest<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    let token = await this.auth.getAccessToken();
    if (!token) {
      throw new ApiError("Your session has expired. Please sign in again.", 401, "unauthorized");
    }
    try {
      return await apiRequest<T>(path, init, token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      token = await this.auth.refreshAccessToken();
      if (!token) throw error;
      return apiRequest<T>(path, init, token);
    }
  }

  private mapProject(
    project: ApiProject,
    projectKey?: string,
    keyPrefix = project.project_key_prefix,
  ): Project {
    return {
      id: project.id,
      name: project.website_name,
      url: project.website_url,
      industry: project.industry,
      createdAt: project.created_at,
      projectKey,
      keyPrefix,
      isActive: project.is_active,
      keyRotatedAt: project.key_rotated_at,
    };
  }
}

const apiAuth = new ApiAuthAdapter();

export const authService: AuthAdapter =
  serviceMode === "mock" ? new MockAuthAdapter() : apiAuth;

export const projectService: ProjectAdapter =
  serviceMode === "mock" ? new MockProjectAdapter() : new ApiProjectAdapter(apiAuth);
