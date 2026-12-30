import type {
  Project,
  ProjectAnalytics,
  ProjectInput,
  ProjectKeyStatus,
  SessionDetail,
  SessionSummary,
  User,
} from "../types";

export const USER_KEY = "brightcone.mock.user";
export const PROJECTS_KEY = "brightcone.mock.projects";

const configuredMode = import.meta.env.VITE_API_MODE;

if (configuredMode && configuredMode !== "api" && configuredMode !== "mock") {
  throw new Error('VITE_API_MODE must be either "api" or "mock".');
}

export const serviceMode =
  configuredMode ?? (import.meta.env.MODE === "test" ? "mock" : "api");

export interface ApiUser {
  id: string;
  full_name: string;
  email: string;
}

export interface ApiTokenResponse {
  access_token: string;
  expires_in: number;
  user: ApiUser;
}

export interface ApiProject {
  id: string;
  website_name: string;
  website_url: string;
  allowed_origins?: string[];
  industry: string;
  created_at: string;
  is_active: boolean;
  enabled?: boolean;
  sample_rate?: number;
  require_consent?: boolean;
  masking_mode?: "strict" | "inputs" | "off";
  mask_selectors?: string[];
  block_selectors?: string[];
  phi?: boolean;
  retention_days?: number;
  project_key_prefix: string;
  key_rotated_at: string | null;
  project_key?: string;
}

export interface ApiProjectKeyStatus {
  project_id: string;
  key_prefix: string;
  is_active: boolean;
  key_rotated_at: string | null;
  key_available: boolean;
  message: string;
  project_key?: string | null;
}

export interface StoredAccount extends User {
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
  deleteSession(projectId: string, sessionId: string): Promise<void>;
  clearEphemeralKeys(): void;
}
