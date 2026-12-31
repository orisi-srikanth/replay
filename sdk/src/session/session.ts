import {
  detectSessionMetadata,
  isSessionMetadata,
  type SessionMetadata,
} from "./metadata";
import {
  clearVisitorId,
  createUuid,
  createUuidV7,
  DEFAULT_PROJECT_SCOPE,
  getOrCreateVisitorId,
  hashScope,
  isDifferentUtcDay,
  parseStoredSession,
  readCookie,
  readStoredSession,
  removeStoredSession,
  SESSION_COOKIE_NAME,
  SESSION_IDLE_LIMIT_MS,
  SESSION_IDLE_LIMIT_SECONDS,
  SESSION_KEY_PREFIX,
  SESSION_MAX_AGE_MS,
  SESSION_PERSIST_INTERVAL_MS,
  SIMULTANEOUS_INIT_WINDOW_MS,
  SYNC_CHANNEL_PREFIX,
  writeCookie,
  writeStoredSession,
  type StoredSession,
} from "./session-storage";

export {
  clearSessionMemoryForTesting,
  clearVisitorId,
  createUuid,
  createUuidV7,
  deleteCookie,
  getOrCreateVisitorId,
  isDifferentUtcDay,
  isValidUuid,
  readCookie,
  SESSION_COOKIE_NAME,
  SESSION_IDLE_LIMIT_MS,
  SESSION_MAX_AGE_MS,
  VISITOR_COOKIE_NAME,
  writeCookie,
} from "./session-storage";
export {
  getInitialNavigationType,
  trackNavigation,
  type NavigationEventMeta,
  type NavigationSource,
} from "./navigation";

export interface ReplaySession {
  id: string;
  visitorId: string;
  startedAt: number;
  pseudonymousUserId?: string;
  metadata: SessionMetadata;
  metadataSent: boolean;
  isExpired(now?: number): boolean;
  touch(): void;
  persist(): void;
  setUserId(pseudonymousUserId?: string): void;
  markMetadataSent(): void;
  getPageSeq(): number;
  nextPageSeq(): number;
  getBatchSeq(): number;
  nextBatchSeq(): number;
  end(options?: { clearVisitor?: boolean }): void;
}

interface SyncMessage {
  type: "session_update" | "session_end";
  projectHash: string;
  session: StoredSession;
  senderTabId: string;
}

export function createSession(
  now = Date.now(),
  detectedMetadata = detectSessionMetadata(),
  pseudonymousUserId?: string,
  projectKey?: string,
  maxSessionDurationMs = SESSION_MAX_AGE_MS,
): ReplaySession {
  const effectiveMaxAgeMs =
    typeof maxSessionDurationMs === "number" &&
    Number.isFinite(maxSessionDurationMs) &&
    maxSessionDurationMs > 0
      ? maxSessionDurationMs
      : SESSION_MAX_AGE_MS;
  const projectHash = projectKey ? hashScope(projectKey) : DEFAULT_PROJECT_SCOPE;
  const scopedKey = `${SESSION_KEY_PREFIX}${projectHash}`;
  const tabId = createUuid();
  const visitorId = getOrCreateVisitorId();

  const saved = readStoredSession(scopedKey);
  const sameUser = (saved?.pseudonymousUserId ?? undefined) === (pseudonymousUserId ?? undefined);
  const sameProject =
    (!saved?.projectHash || saved.projectHash === projectHash) &&
    (!projectKey || !saved?.projectKey || saved.projectKey === projectKey);
  const canReuse =
    saved !== null &&
    !saved.ended &&
    sameUser &&
    sameProject &&
    !isDifferentUtcDay(saved.startedAt, now) &&
    now - saved.lastActivityAt < SESSION_IDLE_LIMIT_MS &&
    now - saved.startedAt < effectiveMaxAgeMs;

  const hasSavedMetadata = Boolean(saved && canReuse && isSessionMetadata(saved.metadata));
  const metadata = hasSavedMetadata && saved?.metadata ? saved.metadata : detectedMetadata;
  const metadataSent = Boolean(hasSavedMetadata && saved?.metadataSent);

  let current: StoredSession = {
    id: saved && canReuse ? saved.id : createUuidV7(now),
    startedAt: saved && canReuse ? saved.startedAt : now,
    lastActivityAt: now,
    projectHash,
    pseudonymousUserId,
    ended: false,
    metadata,
    metadataSent,
    pageSeq: saved && canReuse ? (saved.pageSeq ?? 0) : 0,
    batchSeq: saved && canReuse ? (saved.batchSeq ?? 0) : 0,
  };
  let lastPersistedAt = now;

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel === "function") {
      channel = new BroadcastChannel(`${SYNC_CHANNEL_PREFIX}${projectHash}`);
    }
  } catch {
    channel = null;
  }

  const broadcast = (type: SyncMessage["type"]): void => {
    if (!channel) return;
    try {
      const message: SyncMessage = {
        type,
        projectHash,
        session: { ...current },
        senderTabId: tabId,
      };
      channel.postMessage(message);
    } catch {
      // Ignore BroadcastChannel errors (e.g. closed channel).
    }
  };

  const isSessionExpiredAt = (referenceNow: number): boolean => {
    return (
      current.ended === true ||
      isDifferentUtcDay(current.startedAt, referenceNow) ||
      referenceNow - current.startedAt >= effectiveMaxAgeMs ||
      referenceNow - current.lastActivityAt >= SESSION_IDLE_LIMIT_MS
    );
  };

  const mergeRemoteSession = (remote: StoredSession, referenceNow = Date.now()): void => {
    if (current.ended) return;
    if (remote.projectHash && remote.projectHash !== projectHash) return;
    if (remote.ended && remote.id === current.id) {
      current.ended = true;
      return;
    }
    if (remote.ended) return;
    const remoteSameUser =
      (remote.pseudonymousUserId ?? undefined) === (current.pseudonymousUserId ?? undefined);
    if (!remoteSameUser) return;
    const remoteExpired =
      isDifferentUtcDay(remote.startedAt, referenceNow) ||
      referenceNow - remote.lastActivityAt >= SESSION_IDLE_LIMIT_MS ||
      referenceNow - remote.startedAt >= effectiveMaxAgeMs;
    if (remoteExpired) return;

    if (remote.id === current.id) {
      current.lastActivityAt = Math.max(current.lastActivityAt, remote.lastActivityAt);
      current.pageSeq = Math.max(current.pageSeq ?? 0, remote.pageSeq ?? 0);
      current.batchSeq = Math.max(current.batchSeq ?? 0, remote.batchSeq ?? 0);
      current.metadataSent = Boolean(current.metadataSent || remote.metadataSent);
      return;
    }

    const withinWindow =
      Math.abs(remote.startedAt - current.startedAt) <= SIMULTANEOUS_INIT_WINDOW_MS;
    const remoteWins =
      withinWindow &&
      (remote.startedAt < current.startedAt ||
        (remote.startedAt === current.startedAt && remote.id < current.id));
    if (remoteWins) {
      current = {
        ...current,
        id: remote.id,
        startedAt: remote.startedAt,
        lastActivityAt: Math.max(current.lastActivityAt, remote.lastActivityAt),
        pageSeq: Math.max(current.pageSeq ?? 0, remote.pageSeq ?? 0),
        batchSeq: Math.max(current.batchSeq ?? 0, remote.batchSeq ?? 0),
        metadataSent: Boolean(current.metadataSent || remote.metadataSent),
      };
      writeCookie(SESSION_COOKIE_NAME, current.id, SESSION_IDLE_LIMIT_SECONDS);
    }
  };

  const syncFromStorage = (referenceNow = Date.now()): void => {
    const latest = readStoredSession(scopedKey);
    if (latest) mergeRemoteSession(latest, referenceNow);
  };

  const persist = (notifyPeers = true): void => {
    if (current.ended) return;
    writeStoredSession(scopedKey, current);
    if (notifyPeers) broadcast("session_update");
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== scopedKey || !event.newValue) return;
    const remote = parseStoredSession(event.newValue);
    if (remote) mergeRemoteSession(remote);
  };

  const onChannelMessage = (event: MessageEvent): void => {
    const data = event.data as Partial<SyncMessage> | null;
    if (!data || data.projectHash !== projectHash || data.senderTabId === tabId) return;
    if (data.session) mergeRemoteSession(data.session);
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", onStorage);
  }
  if (channel) {
    channel.addEventListener("message", onChannelMessage);
  }

  persist(true);
  syncFromStorage(now);

  const cleanupSync = (): void => {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("storage", onStorage);
    }
    if (channel) {
      channel.removeEventListener("message", onChannelMessage);
      try {
        channel.close();
      } catch {
        // Ignore close errors.
      }
      channel = null;
    }
  };

  return {
    get id() {
      return current.id;
    },
    visitorId,
    get startedAt() {
      return current.startedAt;
    },
    get pseudonymousUserId() {
      return current.pseudonymousUserId;
    },
    metadata,
    get metadataSent() {
      return current.metadataSent ?? false;
    },
    isExpired: (referenceNow = Date.now()) => isSessionExpiredAt(referenceNow),
    touch: () => {
      if (current.ended) return;
      const touchNow = Date.now();
      if (isSessionExpiredAt(touchNow)) {
        persist(true);
        return;
      }
      current.lastActivityAt = touchNow;
      if (current.lastActivityAt - lastPersistedAt >= SESSION_PERSIST_INTERVAL_MS) {
        lastPersistedAt = current.lastActivityAt;
        syncFromStorage(touchNow);
        persist(true);
      }
    },
    persist: () => {
      if (current.ended) return;
      syncFromStorage();
      lastPersistedAt = Date.now();
      persist(true);
    },
    setUserId: (nextUserId?: string) => {
      if (current.ended) return;
      current.pseudonymousUserId = nextUserId;
      lastPersistedAt = Date.now();
      persist(true);
    },
    markMetadataSent: () => {
      if (current.ended) return;
      current.metadataSent = true;
      lastPersistedAt = Date.now();
      persist(true);
    },
    getPageSeq: () => current.pageSeq ?? 0,
    nextPageSeq: () => {
      if (current.ended) return current.pageSeq ?? 0;
      syncFromStorage();
      const next = (current.pageSeq ?? 0) + 1;
      current.pageSeq = next;
      current.lastActivityAt = Date.now();
      lastPersistedAt = current.lastActivityAt;
      persist(true);
      return next;
    },
    getBatchSeq: () => current.batchSeq ?? 0,
    nextBatchSeq: () => {
      if (current.ended) return current.batchSeq ?? 0;
      syncFromStorage();
      const next = (current.batchSeq ?? 0) + 1;
      current.batchSeq = next;
      // Do not bump lastActivityAt here: automatic heartbeats and background
      // batch flushes must not keep an idle session alive past 30 minutes.
      persist(true);
      return next;
    },
    end: (options?: { clearVisitor?: boolean }) => {
      if (current.ended) return;
      current.ended = true;
      broadcast("session_end");
      cleanupSync();
      const activeCookieSid = readCookie(SESSION_COOKIE_NAME);
      removeStoredSession(scopedKey, !activeCookieSid || activeCookieSid === current.id);
      if (options?.clearVisitor) clearVisitorId();
    },
  };
}
