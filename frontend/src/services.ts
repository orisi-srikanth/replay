import { ApiAuthAdapter } from "./services/api-auth";
import { ApiProjectAdapter } from "./services/api-projects";
import { MockAuthAdapter } from "./services/mock-auth";
import { MockProjectAdapter } from "./services/mock-projects";
import { serviceMode, type AuthAdapter, type ProjectAdapter } from "./services/types";

export { ApiAuthAdapter, ApiProjectAdapter, serviceMode };
export type { AuthAdapter, ProjectAdapter };

const apiAuth = new ApiAuthAdapter();

export const authService: AuthAdapter =
  serviceMode === "mock" ? new MockAuthAdapter() : apiAuth;

export const projectService: ProjectAdapter =
  serviceMode === "mock" ? new MockProjectAdapter() : new ApiProjectAdapter(apiAuth);
