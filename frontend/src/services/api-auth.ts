import { ApiError, apiRequest } from "../api";
import type { User } from "../types";
import type { ApiTokenResponse, ApiUser, AuthAdapter } from "./types";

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

  async refreshAccessToken(failedToken?: string): Promise<string | null> {
    if (
      failedToken &&
      this.hasValidAccessToken() &&
      this.accessToken &&
      this.accessToken !== failedToken
    ) {
      return this.accessToken;
    }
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
