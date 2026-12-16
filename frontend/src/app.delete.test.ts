import { afterAll, describe, expect, it, vi } from "vitest";

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  } as Response;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => window.setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the dashboard update.");
}

describe("project deletion flow", () => {
  it("confirms, calls the API, preserves failed deletions, and redirects after success", async () => {
    vi.stubEnv("VITE_API_MODE", "api");
    vi.stubEnv("VITE_API_BASE_URL", "");
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = "#/projects/project-1";
    let deleteAttempts = 0;
    const project = {
      id: "project-1",
      website_name: "Example Store",
      website_url: "https://example.com",
      industry: "E-commerce & Retail",
      created_at: "2026-12-15T00:00:00Z",
      is_active: true,
      project_key_prefix: "bc_live_A7K9",
      key_rotated_at: null,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = new URL(String(input));
      const method = init?.method ?? "GET";

      if (requestUrl.pathname.endsWith("/auth/refresh")) {
        return response({
          access_token: "access-token",
          expires_in: 900,
          user: {
            id: "user-1",
            full_name: "Taylor Morgan",
            email: "taylor@example.com",
          },
        });
      }
      if (requestUrl.pathname.endsWith("/auth/me")) {
        return response({
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects/project-1/key") {
        return response({
          project_id: "project-1",
          key_prefix: "bc_live_A7K9",
          is_active: true,
          key_rotated_at: null,
          key_available: false,
          message: "The raw key is returned only when created or rotated.",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects/project-1" && method === "GET") {
        return response(project);
      }
      if (requestUrl.pathname === "/api/v1/projects/project-1" && method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          return response({
            detail: { code: "delete_failed", message: "Project deletion failed. Try again." },
          }, 500);
        }
        return response(undefined, 204);
      }
      if (requestUrl.pathname === "/api/v1/projects" && method === "GET") {
        return response([]);
      }
      throw new Error(`Unexpected API request: ${method} ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");
    await waitFor(() => Boolean(document.querySelector("[data-delete-project]")));

    document.querySelector<HTMLButtonElement>("[data-delete-project]")?.click();
    const confirmation = document.querySelector<HTMLElement>(".delete-project-modal");
    expect(confirmation?.querySelector("h2")?.textContent).toBe("Delete Project?");
    expect(confirmation?.querySelector("#delete-project-message")?.textContent).toBe(
      "Are you sure you want to delete this project? This action cannot be undone.",
    );
    expect(confirmation?.textContent).toContain("Cancel");
    expect(confirmation?.textContent).toContain("Delete Project");
    [...(confirmation?.querySelectorAll<HTMLButtonElement>('[data-modal-close]') ?? [])]
      .find((button) => button.textContent?.trim() === "Cancel")
      ?.click();
    expect(document.querySelector(".delete-project-modal")).toBeNull();
    expect(deleteAttempts).toBe(0);

    document.querySelector<HTMLButtonElement>("[data-delete-project]")?.click();
    document.querySelector<HTMLButtonElement>(".delete-project-modal [type='submit']")?.click();
    await waitFor(() =>
      Boolean(document.querySelector(".delete-project-modal .form-message.error")),
    );
    expect(document.querySelector(".delete-project-modal .form-message")?.textContent).toBe(
      "Project deletion failed. Try again.",
    );
    expect(document.querySelector(".project-title h1")?.textContent).toBe("Example Store");
    expect(window.location.hash).toBe("#/projects/project-1");

    document.querySelector<HTMLButtonElement>(".delete-project-modal [type='submit']")?.click();
    await waitFor(() => Boolean(document.querySelector(".toast-notification")));
    expect(window.location.hash).toBe("#/projects");
    expect(document.querySelector(".breadcrumbs b")?.textContent).toBe("Projects");
    expect(document.querySelector(".project-row")).toBeNull();
    expect(document.querySelector(".toast-notification")?.textContent).toBe(
      "Project deleted successfully.",
    );
    const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(deleteCall?.[0]).toBe("http://localhost:8000/api/v1/projects/project-1");
    expect((deleteCall?.[1]?.headers as Headers).get("Authorization")).toBe(
      "Bearer access-token",
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.innerHTML = "";
    window.location.hash = "";
  });
});
