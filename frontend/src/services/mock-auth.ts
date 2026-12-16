import type { User } from "../types";
import { USER_KEY, type AuthAdapter, type StoredAccount } from "./types";

export class MockAuthAdapter implements AuthAdapter {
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
