import { beforeEach, describe, expect, it } from "vitest";
import { authService, projectService } from "./services";

describe("frontend services", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("authenticates accounts created in the current page session", async () => {
    const email = `preview-${Date.now()}@example.com`;
    await authService.signUp("Taylor Morgan", email, "brightcone-demo");

    await expect(authService.signIn(email, "wrong-password")).rejects.toThrow(
      "Email or password is incorrect.",
    );
    await expect(authService.signIn(email, "brightcone-demo")).resolves.toEqual({
      name: "Taylor Morgan",
      email,
    });

    await authService.signOut();
    await expect(authService.currentUser()).resolves.toBeNull();
  });

  it("persists preview project details without generating a project key", async () => {
    const project = await projectService.create({
      name: "Example Store",
      url: "https://example.com",
      industry: "E-commerce & Retail",
    });
    expect(project.projectKey).toBeUndefined();
    expect(await projectService.get(project.id)).toEqual(project);
    expect(await projectService.list()).toEqual([project]);
  });

  it("keeps a remembered preview session after the current tab closes", async () => {
    const email = `remember-${Date.now()}@example.com`;
    await authService.signUp("Jamie Lee", email, "brightcone-demo");
    await authService.signIn(email, "brightcone-demo", true);

    expect(localStorage.getItem("brightcone.mock.user")).not.toBeNull();
    expect(sessionStorage.getItem("brightcone.mock.user")).toBeNull();
    await expect(authService.currentUser()).resolves.toEqual({
      name: "Jamie Lee",
      email,
    });
  });

  it("reports corrupted saved project data instead of hiding it", async () => {
    localStorage.setItem("brightcone.mock.projects", "{");

    await expect(projectService.list()).rejects.toThrow(
      "Saved preview projects could not be read from browser storage.",
    );
  });
});
