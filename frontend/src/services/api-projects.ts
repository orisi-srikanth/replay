import { ApiError, apiRequest } from "../api";
import type {
  Project,
  ProjectAnalytics,
  ProjectInput,
  ProjectKeyStatus,
  SessionDetail,
  SessionSummary,
} from "../types";
import type { ApiAuthAdapter } from "./api-auth";
import type {
  ApiProject,
  ApiProjectKeyStatus,
  ProjectAdapter,
} from "./types";

export class ApiProjectAdapter implements ProjectAdapter {
  private readonly issuedKeys = new Map<string, string>();

  constructor(private readonly auth: ApiAuthAdapter) {}

  async list(): Promise<Project[]> {
    const projects = await this.authorizedRequest<ApiProject[]>("/projects");
    return projects.map((project) => this.mapProject(project));
  }

  async create(input: ProjectInput): Promise<Project> {
    const payload: Record<string, unknown> = {
      website_name: input.name.trim(),
      website_url: input.url.trim(),
      industry: input.industry,
    };
    if (input.allowedOrigins && input.allowedOrigins.length > 0) {
      payload.allowed_origins = input.allowedOrigins;
    }
    const project = await this.authorizedRequest<ApiProject & { project_key: string }>(
      "/projects",
      {
        method: "POST",
        body: JSON.stringify(payload),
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
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.website_name = input.name.trim();
    if (input.url !== undefined) body.website_url = input.url.trim();
    if (input.industry !== undefined) body.industry = input.industry;
    if (input.allowedOrigins !== undefined) body.allowed_origins = input.allowedOrigins;
    if (input.enabled !== undefined) body.enabled = input.enabled;
    if (input.sampleRate !== undefined) body.sample_rate = input.sampleRate;
    if (input.requireConsent !== undefined) body.require_consent = input.requireConsent;
    if (input.maskingMode !== undefined) body.masking_mode = input.maskingMode;
    if (input.maskSelectors !== undefined) body.mask_selectors = input.maskSelectors;
    if (input.blockSelectors !== undefined) body.block_selectors = input.blockSelectors;
    if (input.phi !== undefined) body.phi = input.phi;
    if (input.retentionDays !== undefined) body.retention_days = input.retentionDays;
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

  async deleteSession(projectId: string, sessionId: string): Promise<void> {
    await this.authorizedRequest<void>(
      `/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
  }

  clearEphemeralKeys(): void {
    this.issuedKeys.clear();
  }

  private async authorizedRequest<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const token = await this.auth.getAccessToken();
    if (!token) {
      throw new ApiError("Your session has expired. Please sign in again.", 401, "unauthorized");
    }
    try {
      return await apiRequest<T>(path, init, token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      const refreshedToken = await this.auth.refreshAccessToken(token);
      if (!refreshedToken) {
        throw new ApiError("Your session has expired. Please sign in again.", 401, "unauthorized");
      }
      return apiRequest<T>(path, init, refreshedToken);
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
      allowedOrigins: project.allowed_origins,
      industry: project.industry,
      createdAt: project.created_at,
      projectKey,
      keyPrefix,
      isActive: project.is_active,
      enabled: project.enabled,
      sampleRate: project.sample_rate,
      requireConsent: project.require_consent,
      maskingMode: project.masking_mode,
      maskSelectors: project.mask_selectors,
      blockSelectors: project.block_selectors,
      phi: project.phi,
      retentionDays: project.retention_days,
      keyRotatedAt: project.key_rotated_at,
    };
  }
}
