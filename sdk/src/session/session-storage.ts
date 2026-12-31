import type { SessionMetadata } from "./metadata";

export const VISITOR_COOKIE_NAME = "_rp_vid";
export const SESSION_COOKIE_NAME = "_rp_sid";
export const VISITOR_STORAGE_KEY = "brightcone.replay.vid";
export const SESSION_STORAGE_KEY = "brightcone.replay.session";
export const SESSION_KEY_PREFIX = "brightcone.replay.session.";
export const SYNC_CHANNEL_PREFIX = "brightcone.replay.sync.";
export const VISITOR_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
export const SESSION_IDLE_LIMIT_MS = 30 * 60 * 1000;
export const SESSION_IDLE_LIMIT_SECONDS = 30 * 60;
export const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SIMULTANEOUS_INIT_WINDOW_MS = 2_000;
export const SESSION_PERSIST_INTERVAL_MS = 60_000;
export const DEFAULT_PROJECT_SCOPE = "default";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MS_PER_UTC_DAY = 24 * 60 * 60 * 1000;

export function isDifferentUtcDay(startMs: number, referenceMs: number): boolean {
  return Math.floor(startMs / MS_PER_UTC_DAY) !== Math.floor(referenceMs / MS_PER_UTC_DAY);
}

const memorySessionStore = new Map<string, string>();
let memoryVisitorId: string | null = null;

export interface StoredSession {
  id: string;
  startedAt: number;
  lastActivityAt: number;
  projectHash?: string;
  projectKey?: string;
  pseudonymousUserId?: string;
  ended?: boolean;
  metadata?: SessionMetadata;
  metadataSent?: boolean;
  pageSeq?: number;
  batchSeq?: number;
}

export function hashScope(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function isValidUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function readCookie(name: string): string | null {
  try {
    if (typeof document === "undefined" || typeof document.cookie !== "string") {
      return null;
    }
    const prefix = `${encodeURIComponent(name)}=`;
    const parts = document.cookie.split(";");
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index].trim();
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function writeCookie(name: string, value: string, maxAgeSeconds: number): boolean {
  try {
    if (typeof document === "undefined") return false;
    const isHttps =
      typeof window !== "undefined" && window.location?.protocol === "https:";
    const attrs = [
      `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
      `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
      "Path=/",
      "SameSite=Lax",
    ];
    if (isHttps) attrs.push("Secure");
    document.cookie = attrs.join("; ");
    if (maxAgeSeconds <= 0) return true;
    return readCookie(name) === value;
  } catch {
    return false;
  }
}

export function deleteCookie(name: string): void {
  writeCookie(name, "", 0);
}

export function getSafeStorage(kind: "local" | "session"): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = kind === "local" ? window.localStorage : window.sessionStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

export function createUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export function createUuidV7(now = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const timestamp = Math.max(0, Math.floor(now));
  const high = Math.floor(timestamp / 0x100000000);
  const low = timestamp >>> 0;
  bytes[0] = (high >>> 8) & 0xff;
  bytes[1] = high & 0xff;
  bytes[2] = (low >>> 24) & 0xff;
  bytes[3] = (low >>> 16) & 0xff;
  bytes[4] = (low >>> 8) & 0xff;
  bytes[5] = low & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export function getOrCreateVisitorId(): string {
  const fromCookie = readCookie(VISITOR_COOKIE_NAME);
  if (isValidUuid(fromCookie)) {
    writeCookie(VISITOR_COOKIE_NAME, fromCookie, VISITOR_MAX_AGE_SECONDS);
    return fromCookie;
  }
  const local = getSafeStorage("local");
  if (local) {
    try {
      const fromStorage = local.getItem(VISITOR_STORAGE_KEY);
      if (isValidUuid(fromStorage)) {
        writeCookie(VISITOR_COOKIE_NAME, fromStorage, VISITOR_MAX_AGE_SECONDS);
        return fromStorage;
      }
    } catch {
      // Ignore storage read failure.
    }
  }
  const visitorId = memoryVisitorId && isValidUuid(memoryVisitorId)
    ? memoryVisitorId
    : createUuid();
  memoryVisitorId = visitorId;
  writeCookie(VISITOR_COOKIE_NAME, visitorId, VISITOR_MAX_AGE_SECONDS);
  if (local) {
    try {
      local.setItem(VISITOR_STORAGE_KEY, visitorId);
    } catch {
      // Ignore storage quota/privacy-mode errors.
    }
  }
  return visitorId;
}

export function clearVisitorId(): void {
  memoryVisitorId = null;
  deleteCookie(VISITOR_COOKIE_NAME);
  const local = getSafeStorage("local");
  if (local) {
    try {
      local.removeItem(VISITOR_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export function clearSessionMemoryForTesting(): void {
  memorySessionStore.clear();
  memoryVisitorId = null;
}

export function parseStoredSession(serialized: string | null): StoredSession | null {
  if (!serialized) return null;
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      "startedAt" in parsed &&
      "lastActivityAt" in parsed &&
      typeof parsed.id === "string" &&
      typeof parsed.startedAt === "number" &&
      Number.isFinite(parsed.startedAt) &&
      typeof parsed.lastActivityAt === "number" &&
      Number.isFinite(parsed.lastActivityAt)
    ) {
      const record = parsed as StoredSession;
      return {
        ...record,
        pageSeq:
          typeof record.pageSeq === "number" && Number.isInteger(record.pageSeq) && record.pageSeq >= 0
            ? record.pageSeq
            : 0,
        batchSeq:
          typeof record.batchSeq === "number" && Number.isInteger(record.batchSeq) && record.batchSeq >= 0
            ? record.batchSeq
            : 0,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function readStoredSession(scopedKey: string): StoredSession | null {
  const local = getSafeStorage("local");
  if (local) {
    try {
      const parsed = parseStoredSession(local.getItem(scopedKey));
      if (parsed) return parsed;
    } catch {
      // Fall through to sessionStorage / memory.
    }
  }
  const session = getSafeStorage("session");
  if (session) {
    try {
      const parsed = parseStoredSession(session.getItem(scopedKey));
      if (parsed) return parsed;
      const legacy = parseStoredSession(session.getItem(SESSION_STORAGE_KEY));
      if (legacy) return legacy;
    } catch {
      // Fall through to memory.
    }
  }
  return parseStoredSession(memorySessionStore.get(scopedKey) ?? null);
}

export function writeStoredSession(scopedKey: string, value: StoredSession): void {
  const serialized = JSON.stringify(value);
  memorySessionStore.set(scopedKey, serialized);
  const local = getSafeStorage("local");
  if (local) {
    try {
      local.setItem(scopedKey, serialized);
    } catch {
      // Ignore quota / privacy-mode errors.
    }
  }
  const session = getSafeStorage("session");
  if (session) {
    try {
      session.setItem(scopedKey, serialized);
    } catch {
      // Ignore quota / privacy-mode errors.
    }
  }
  writeCookie(SESSION_COOKIE_NAME, value.id, SESSION_IDLE_LIMIT_SECONDS);
}

export function removeStoredSession(scopedKey: string, expireSessionCookie: boolean): void {
  memorySessionStore.delete(scopedKey);
  const local = getSafeStorage("local");
  if (local) {
    try {
      local.removeItem(scopedKey);
    } catch {
      // Ignore storage errors.
    }
  }
  const session = getSafeStorage("session");
  if (session) {
    try {
      session.removeItem(scopedKey);
      session.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  if (expireSessionCookie) {
    deleteCookie(SESSION_COOKIE_NAME);
  }
}
