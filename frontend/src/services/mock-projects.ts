import { ApiError } from "../api";
import type {
  Project,
  ProjectAnalytics,
  ProjectInput,
  ProjectKeyStatus,
  SessionDetail,
  SessionSummary,
} from "../types";
import { PROJECTS_KEY, type ProjectAdapter } from "./types";

export class MockProjectAdapter implements ProjectAdapter {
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

  async deleteSession(): Promise<void> {
    throw new ApiError("Session deletion is unavailable in preview mode.", 501);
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
