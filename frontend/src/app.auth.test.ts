import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hashListeners: EventListenerOrEventListenerObject[] = [];
const originalAddEventListener = window.addEventListener.bind(window);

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
  throw new Error("Timed out waiting for authentication navigation.");
}

describe("authentication route restoration", () => {
  beforeEach(() => {
    vi.spyOn(window, "addEventListener").mockImplementation(((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "hashchange") hashListeners.push(listener);
      originalAddEventListener(type, listener, options);
    }) as typeof window.addEventListener);
  });

  afterEach(() => {
    while (hashListeners.length > 0) {
      const listener = hashListeners.pop();
      if (listener) window.removeEventListener("hashchange", listener);
    }
    vi.restoreAllMocks();
  });

  it("preserves protected routes through sign-in and redirects signed-in visitors away from auth pages", async () => {
    vi.stubEnv("VITE_API_MODE", "api");
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = "#/settings";
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = new URL(String(input));
      const method = init?.method ?? "GET";

      if (requestUrl.pathname.endsWith("/auth/refresh") && method === "POST") {
        refreshCalls += 1;
        return response({
          detail: {
            code: "invalid_refresh_token",
            message: "A valid refresh token is required.",
          },
        }, 401);
      }
      if (requestUrl.pathname.endsWith("/auth/login")) {
        return response({
          access_token: "restored-after-login",
          expires_in: 900,
          user: {
            id: "user-1",
            full_name: "Taylor Morgan",
            email: "taylor@example.com",
          },
        });
      }
      if (requestUrl.pathname.endsWith("/auth/logout")) {
        return response(undefined, 204);
      }
      if (requestUrl.pathname === "/api/v1/projects" && method === "GET") {
        return response([]);
      }
      throw new Error(`Unexpected API request: ${method} ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");

    await waitFor(() => Boolean(document.querySelector("#auth-form")));
    expect(window.location.hash).toContain("/signin?returnTo=%2Fsettings");
    document.querySelector<HTMLInputElement>("#email")!.value = "taylor@example.com";
    document.querySelector<HTMLInputElement>("#password")!.value = "strong-password";
    document.querySelector<HTMLFormElement>("#auth-form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await waitFor(() => window.location.hash === "#/settings");
    expect(document.querySelector(".breadcrumbs b")?.textContent).toBe("Settings");

    window.location.hash = "#/signin";
    await waitFor(() => window.location.hash === "#/app");
    expect(document.querySelector(".dashboard-page h1")?.textContent).toContain("Taylor");

    document.querySelector<HTMLButtonElement>("[data-logout]")?.click();
    await waitFor(() => Boolean(document.querySelector("#auth-form")));
    expect(window.location.hash).toBe("#/signin");
    expect(refreshCalls).toBe(2);
    const logoutCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        new URL(String(url)).pathname.endsWith("/auth/logout") &&
        init?.method === "POST",
    );
    expect(logoutCall).toBeDefined();
    expect(logoutCall?.[1]?.credentials).toBe("include");
    expect((logoutCall?.[1]?.headers as Headers).get("Authorization")).toBe(
      "Bearer restored-after-login",
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.innerHTML = "";
    window.location.hash = "";
    window.history.replaceState(null, "", "/");
  });

  it("loads /signup, /signin, and /login even on pathname routes or refresh-check errors", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_API_MODE", "api");
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = "";
    window.history.replaceState(null, "", "/signup");

    const fetchMock = vi.fn(async () => response({ detail: "Not Found" }, 404));
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");

    await waitFor(() => Boolean(document.querySelector('#auth-form[data-mode="signup"]')));
    expect(document.body.textContent).not.toContain("Unable to load this page");

    window.history.replaceState(null, "", "/login");
    window.location.hash = "#/login";
    await waitFor(() => Boolean(document.querySelector('#auth-form[data-mode="signin"]')));
    expect(document.body.textContent).not.toContain("Unable to load this page");

    window.location.hash = "#/";
    await waitFor(() => Boolean(document.querySelector(".landing")));
  });

  it("restores the dashboard session on browser refresh without flashing sign-in", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_API_MODE", "api");
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, "", "/");
    window.location.hash = "#/app";

    let resolveRefresh!: (value: Response) => void;
    const refreshPromise = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      if (requestUrl.pathname.endsWith("/auth/refresh")) return refreshPromise;
      if (requestUrl.pathname.endsWith("/auth/me")) {
        return response({
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects") return response([]);
      throw new Error(`Unexpected API request: ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");

    expect(document.body.textContent).toContain("Loading");
    expect(document.querySelector("#auth-form")).toBeNull();
    resolveRefresh(response({
      access_token: "restored-token",
      expires_in: 900,
      user: { id: "user-1", full_name: "Taylor Morgan", email: "taylor@example.com" },
    }));

    await waitFor(() => Boolean(document.querySelector(".dashboard-page h1")));
    expect(window.location.hash).toBe("#/app");
    expect(document.querySelector(".dashboard-page h1")?.textContent).toContain("Taylor");
  });

  it("redirects to sign-in on 401 when refresh expires during dashboard navigation", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_API_MODE", "api");
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, "", "/");
    window.location.hash = "#/signin";

    let rejectRefresh = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      if (requestUrl.pathname.endsWith("/auth/refresh")) {
        return response({ detail: { code: "expired_refresh_token", message: "Expired" } }, 401);
      }
      if (requestUrl.pathname.endsWith("/auth/login")) {
        return response({
          access_token: "initial-token",
          expires_in: 900,
          user: { id: "user-1", full_name: "Taylor Morgan", email: "taylor@example.com" },
        });
      }
      if (requestUrl.pathname === "/api/v1/projects") return response([]);
      if (requestUrl.pathname === "/api/v1/projects/project-1") {
        rejectRefresh = true;
        return response({ detail: { code: "unauthorized", message: "Expired" } }, 401);
      }
      throw new Error(`Unexpected API request: ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");

    await waitFor(() => Boolean(document.querySelector("#auth-form")));
    document.querySelector<HTMLInputElement>("#email")!.value = "taylor@example.com";
    document.querySelector<HTMLInputElement>("#password")!.value = "strong-password";
    document.querySelector<HTMLFormElement>("#auth-form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await waitFor(() => window.location.hash === "#/app");

    window.location.hash = "#/projects/project-1/dashboard";
    await waitFor(() => Boolean(document.querySelector("#auth-form")));
    expect(rejectRefresh).toBe(true);
    expect(window.location.hash).toContain("/signin?returnTo=%2Fprojects%2Fproject-1%2Fdashboard");
  });

  it("recovers after a temporary server error on refresh without logging out", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_API_MODE", "api");
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, "", "/");
    window.location.hash = "#/app";

    let refreshAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      if (requestUrl.pathname.endsWith("/auth/refresh")) {
        refreshAttempts += 1;
        if (refreshAttempts === 1) {
          return response({ detail: "Temporary outage" }, 500);
        }
        return response({
          access_token: "recovered-token",
          expires_in: 900,
          user: { id: "user-1", full_name: "Taylor Morgan", email: "taylor@example.com" },
        });
      }
      if (requestUrl.pathname.endsWith("/auth/me")) {
        return response({
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        });
      }
      if (requestUrl.pathname === "/api/v1/projects") return response([]);
      throw new Error(`Unexpected API request: ${requestUrl.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await import("./app");

    await waitFor(() => Boolean(document.querySelector("[data-retry]")));
    expect(window.location.hash).toBe("#/app");
    document.querySelector<HTMLButtonElement>("[data-retry]")?.click();

    await waitFor(() => Boolean(document.querySelector(".dashboard-page h1")));
    expect(window.location.hash).toBe("#/app");
    expect(refreshAttempts).toBe(2);
  });
});
