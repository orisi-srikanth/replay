import { afterEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "./api";
import { ApiAuthAdapter, ApiProjectAdapter, serviceMode } from "./services";

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("backend API adapters", () => {
  it("uses mock services by default in test mode", () => {
    expect(serviceMode).toBe("mock");
  });

  it("maps authentication requests and keeps bearer tokens in memory", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        id: "user-1",
        full_name: "Taylor Morgan",
        email: "taylor@example.com",
        is_active: true,
        created_at: "2026-12-15T00:00:00Z",
        updated_at: "2026-12-15T00:00:00Z",
      }, 201))
      .mockResolvedValueOnce(response({
        access_token: "access-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockResolvedValueOnce(response({
        id: "user-1",
        full_name: "Taylor Morgan",
        email: "taylor@example.com",
      }));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();

    await auth.signUp("Taylor Morgan", "TAYLOR@example.com", "strong-password");
    const user = await auth.signIn("TAYLOR@example.com", "strong-password", true);
    const me = await auth.getMe();

    expect(user).toEqual({
      id: "user-1",
      name: "Taylor Morgan",
      email: "taylor@example.com",
    });
    expect(me).toEqual(user);
    expect(await auth.getAccessToken()).toBe("access-token");
    expect(fetchMock.mock.calls[0][0]).toBe(`${API_BASE_URL}/auth/signup`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      full_name: "Taylor Morgan",
      email: "taylor@example.com",
      password: "strong-password",
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      email: "taylor@example.com",
      password: "strong-password",
      remember_me: true,
    });
    expect(fetchMock.mock.calls[1][1].credentials).toBe("include");
    expect(fetchMock.mock.calls[2][1].headers.get("Authorization")).toBe(
      "Bearer access-token",
    );
  });

  it("restores from the refresh cookie, fetches /auth/me, and shares concurrent refreshes", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        access_token: "restored-access-token",
        expires_in: 900,
        user: {
          id: "refresh-user",
          full_name: "Refresh User",
          email: "refresh@example.com",
        },
      }))
      .mockResolvedValueOnce(response({
        id: "refresh-user",
        full_name: "Fresh Profile",
        email: "profile@example.com",
      }));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();

    const [first, second] = await Promise.all([
      auth.currentUser(),
      auth.currentUser(),
    ]);

    expect(first).toEqual({
      id: "refresh-user",
      name: "Fresh Profile",
      email: "profile@example.com",
    });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(`${API_BASE_URL}/auth/refresh`);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(fetchMock.mock.calls[0][1].credentials).toBe("include");
    expect(fetchMock.mock.calls[1][0]).toBe(`${API_BASE_URL}/auth/me`);
    expect(fetchMock.mock.calls[1][1].headers.get("Authorization")).toBe(
      "Bearer restored-access-token",
    );
  });

  it("does not repeat a rejected refresh request until a new login succeeds", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({
      detail: {
        code: "invalid_refresh_token",
        message: "A valid refresh token is required.",
      },
    }, 401));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();

    const [first, second] = await Promise.all([
      auth.currentUser(),
      auth.currentUser(),
    ]);
    const third = await auth.currentUser();

    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(third).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retrieves the encrypted persistent key without browser storage", async () => {
    const project = {
      id: "project-1",
      website_name: "Example Store",
      website_url: "https://example.com/",
      industry: "E-commerce & Retail",
      created_at: "2026-12-15T00:00:00Z",
      is_active: true,
      project_key_prefix: "bc_live_A7K9",
      key_rotated_at: null,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        access_token: "access-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockResolvedValueOnce(response({ ...project, project_key: "bc_live_A7K9KEY123456789" }, 201))
      .mockResolvedValueOnce(response(project))
      .mockResolvedValueOnce(response({
        project_id: "project-1",
        key_prefix: "bc_live_A7K9",
        is_active: true,
        key_rotated_at: null,
        key_available: true,
        project_key: "bc_live_A7K9KEY123456789",
        message: "The current project key is available to its owner.",
      }))
      .mockResolvedValueOnce(response({
        project_id: "project-1",
        key_prefix: "bc_live_A7K9",
        is_active: true,
        key_rotated_at: null,
        key_available: true,
        project_key: "bc_live_A7K9KEY123456789",
        message: "The current project key is available to its owner.",
      }));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();
    await auth.signIn("taylor@example.com", "strong-password");
    const projects = new ApiProjectAdapter(auth);

    const created = await projects.create({
      name: "Example Store",
      url: "https://example.com",
      industry: "E-commerce & Retail",
    });
    projects.clearEphemeralKeys();
    const detail = await projects.get(created.id);
    const keyStatus = await projects.getKeyStatus(created.id);
    projects.clearEphemeralKeys();
    const persistedKeyStatus = await projects.getKeyStatus(created.id);

    expect(created.projectKey).toBe("bc_live_A7K9KEY123456789");
    expect(detail?.projectKey).toBeUndefined();
    expect(detail?.keyPrefix).toBe("bc_live_A7K9");
    expect(keyStatus.projectKey).toBe(created.projectKey);
    expect(persistedKeyStatus.projectKey).toBe(created.projectKey);
    expect(localStorage.getItem("brightcone.project.key")).toBeNull();
    expect(sessionStorage.getItem("brightcone.project.key")).toBeNull();
    expect(fetchMock.mock.calls[1][0]).toBe(`${API_BASE_URL}/projects`);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      website_name: "Example Store",
      website_url: "https://example.com",
      industry: "E-commerce & Retail",
    });
    expect(fetchMock.mock.calls[3][0]).toBe(`${API_BASE_URL}/projects/project-1/key`);
  });

  it("deletes projects through the authenticated backend endpoint", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        access_token: "access-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockResolvedValueOnce(response(undefined, 204));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();
    await auth.signIn("taylor@example.com", "strong-password");

    await new ApiProjectAdapter(auth).delete("project-1");

    expect(fetchMock.mock.calls[1][0]).toBe(`${API_BASE_URL}/projects/project-1`);
    expect(fetchMock.mock.calls[1][1].method).toBe("DELETE");
    expect(fetchMock.mock.calls[1][1].headers.get("Authorization")).toBe(
      "Bearer access-token",
    );
  });

  it("turns backend errors into readable API errors", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response({
      detail: {
        code: "email_in_use",
        message: "An account with this email already exists.",
      },
    }, 409));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();

    await expect(
      auth.signUp("Taylor Morgan", "taylor@example.com", "strong-password"),
    ).rejects.toMatchObject({
      status: 409,
      code: "email_in_use",
      message: "An account with this email already exists.",
    });
  });

  it("surfaces field validation failures returned by FastAPI", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response({
      detail: [{
        type: "value_error",
        loc: ["body", "email"],
        msg: "Enter a valid email address.",
      }],
    }, 422));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();

    await expect(
      auth.signUp("Taylor Morgan", "invalid-email", "strong-password"),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_error",
      message: "Enter a valid email address.",
    });
  });

  it("recovers from temporary refresh errors and avoids duplicate refreshes across concurrent 401 calls", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ detail: "Temporary outage" }, 500))
      .mockResolvedValueOnce(response({
        access_token: "stale-access-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockResolvedValueOnce(response({
        id: "user-1",
        full_name: "Taylor Morgan",
        email: "taylor@example.com",
      }))
      .mockResolvedValueOnce(response({ detail: { code: "unauthorized", message: "Expired" } }, 401))
      .mockResolvedValueOnce(response({ detail: { code: "unauthorized", message: "Expired" } }, 401))
      .mockResolvedValueOnce(response({
        access_token: "fresh-access-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockResolvedValueOnce(response({
        id: "user-1",
        full_name: "Taylor Morgan",
        email: "taylor@example.com",
      }))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response({
        total_sessions: 0,
        total_page_views: 0,
        average_session_duration_seconds: 0,
        total_clicks: 0,
        scroll_depth_percent: 0,
        recent_sessions: [],
        session_trends: [],
        most_visited_pages: [],
        device_breakdown: [],
        browser_breakdown: [],
        os_breakdown: [],
      }));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();
    const projects = new ApiProjectAdapter(auth);

    await expect(auth.currentUser()).rejects.toMatchObject({ status: 500 });
    expect(await auth.currentUser()).toMatchObject({ id: "user-1" });

    const [listResult, analyticsResult] = await Promise.all([
      projects.list(),
      projects.analytics("project-1"),
    ]);

    expect(listResult).toEqual([]);
    expect(analyticsResult.total_sessions).toBe(0);
    const refreshCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/auth/refresh"),
    );
    expect(refreshCalls).toHaveLength(3);
  });

  it("keeps the in-memory session intact on temporary network failures", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        access_token: "active-token",
        expires_in: 900,
        user: {
          id: "user-1",
          full_name: "Taylor Morgan",
          email: "taylor@example.com",
        },
      }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    const auth = new ApiAuthAdapter();
    const projects = new ApiProjectAdapter(auth);

    await auth.signIn("taylor@example.com", "strong-password");
    await expect(projects.list()).rejects.toMatchObject({
      status: 0,
      code: "api_unavailable",
    });
    expect(await auth.getAccessToken()).toBe("active-token");
  });
});
