import {
  detectSessionMetadata,
  isSessionMetadata,
  type SessionMetadata,
} from "./metadata";

const SESSION_STORAGE_KEY = "brightcone.replay.session";
const SESSION_IDLE_LIMIT_MS = 30 * 60 * 1000;
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface ReplaySession {
  id: string;
  startedAt: number;
  metadata: SessionMetadata;
  metadataSent: boolean;
  touch(): void;
  markMetadataSent(): void;
}

interface StoredSession {
  id: string;
  startedAt: number;
  lastActivityAt: number;
  metadata?: SessionMetadata;
  metadataSent?: boolean;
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

export function createSession(
  now = Date.now(),
  detectedMetadata = detectSessionMetadata(),
): ReplaySession {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }

  let saved: StoredSession | null = null;
  if (storage) {
    try {
      const serialized = storage.getItem(SESSION_STORAGE_KEY);
      if (serialized) {
        const parsed: unknown = JSON.parse(serialized);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "id" in parsed &&
          "startedAt" in parsed &&
          "lastActivityAt" in parsed &&
          typeof parsed.id === "string" &&
          typeof parsed.startedAt === "number" &&
          typeof parsed.lastActivityAt === "number"
        ) {
          saved = parsed as StoredSession;
        }
      }
    } catch {
      saved = null;
    }
  }

  const canReuse =
    saved !== null &&
    now - saved.lastActivityAt < SESSION_IDLE_LIMIT_MS &&
    now - saved.startedAt < SESSION_MAX_AGE_MS;
  const hasSavedMetadata = Boolean(saved && canReuse && isSessionMetadata(saved.metadata));
  const metadata = hasSavedMetadata && saved?.metadata
    ? saved.metadata
    : detectedMetadata;
  const metadataSent = Boolean(
    hasSavedMetadata && saved?.metadataSent,
  );
  const current: StoredSession = {
    id: saved && canReuse ? saved.id : createUuid(),
    startedAt: saved && canReuse ? saved.startedAt : now,
    lastActivityAt: now,
    metadata,
    metadataSent,
  };
  let lastPersistedAt = now;

  const persist = (): void => {
    if (!storage) return;
    try {
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(current));
    } catch {
      storage = null;
    }
  };
  persist();

  return {
    id: current.id,
    startedAt: current.startedAt,
    metadata,
    get metadataSent() {
      return current.metadataSent ?? false;
    },
    touch: () => {
      current.lastActivityAt = Date.now();
      if (current.lastActivityAt - lastPersistedAt >= 60_000) {
        lastPersistedAt = current.lastActivityAt;
        persist();
      }
    },
    markMetadataSent: () => {
      current.metadataSent = true;
      lastPersistedAt = Date.now();
      persist();
    },
  };
}

export function trackNavigation(onNavigate: (url: string) => void): () => void {
  let lastUrl = window.location.href;
  const notify = (): void => {
    const url = window.location.href;
    if (url === lastUrl) return;
    lastUrl = url;
    onNavigate(url);
  };
  const originalPushState = window.history.pushState;
  const originalReplaceState = window.history.replaceState;
  const wrappedPushState: History["pushState"] = function (
    this: History,
    ...args: Parameters<History["pushState"]>
  ) {
    originalPushState.apply(this, args);
    notify();
  };
  const wrappedReplaceState: History["replaceState"] = function (
    this: History,
    ...args: Parameters<History["replaceState"]>
  ) {
    originalReplaceState.apply(this, args);
    notify();
  };
  window.history.pushState = wrappedPushState;
  window.history.replaceState = wrappedReplaceState;
  window.addEventListener("popstate", notify);
  window.addEventListener("hashchange", notify);

  return () => {
    if (window.history.pushState === wrappedPushState) {
      window.history.pushState = originalPushState;
    }
    if (window.history.replaceState === wrappedReplaceState) {
      window.history.replaceState = originalReplaceState;
    }
    window.removeEventListener("popstate", notify);
    window.removeEventListener("hashchange", notify);
  };
}
