
import {
  detectSessionMetadata,
  isSessionMetadata,
  type SessionMetadata,
} from "./metadata";

import {
  clearVisitorId,
  createUuid,
  getOrCreateVisitorId,
  hashScope,
  parseStoredSession,
  readCookie,
  readStoredSession,
  removeStoredSession,
  writeCookie,
  writeStoredSession,
  type StoredSession,
} from "./session-storage";

import { getSessionConfig } from "./session-config";

// Preserve existing utility exports.
export {
  clearSessionMemoryForTesting,
  clearVisitorId,
  createUuid,
  deleteCookie,
  getOrCreateVisitorId,
  isValidUuid,
  readCookie,
  writeCookie,
} from "./session-storage";

// Export session configuration functions.
export {
  configureSession,
  getSessionConfig,
  resetSessionConfig,
} from "./session-config";

// Navigation exports.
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
  maxSessionDurationMs?: number,
): ReplaySession {
  // Read configuration.
  const config = getSessionConfig();

  // Validate session duration.
  const effectiveMaxAgeMs =
    typeof maxSessionDurationMs === "number" &&
    Number.isFinite(maxSessionDurationMs) &&
    maxSessionDurationMs > 0
      ? maxSessionDurationMs
      : config.sessionMaxAgeMs;

  // Identify project scope.
  const projectHash = projectKey
    ? hashScope(projectKey)
    : config.defaultProjectScope;

  const scopedKey = `${config.sessionKeyPrefix}${projectHash}`;

  // Generate tab and visitor IDs.
  const tabId = createUuid();
  const visitorId = getOrCreateVisitorId();

  // Read previously stored session.
  const saved = readStoredSession(scopedKey);

  // Validate existing session.
  const sameUser =
    (saved?.pseudonymousUserId ?? undefined) ===
    (pseudonymousUserId ?? undefined);

  const sameProject =
    (!saved?.projectHash || saved.projectHash === projectHash) &&
    (!projectKey || !saved?.projectKey || saved.projectKey === projectKey);

  const canReuse =
    saved !== null &&
    !saved.ended &&
    sameUser &&
    sameProject &&
    now - saved.lastActivityAt < config.sessionIdleLimitMs &&
    now - saved.startedAt < effectiveMaxAgeMs;

  // Restore metadata when reusing a session.
  const hasSavedMetadata = Boolean(
    saved && canReuse && isSessionMetadata(saved.metadata),
  );

  const metadata =
    hasSavedMetadata && saved?.metadata
      ? saved.metadata
      : detectedMetadata;

  const metadataSent = Boolean(
    hasSavedMetadata && saved?.metadataSent,
  );

  // Create or reuse session data.
  let current: StoredSession = {
    id: saved && canReuse ? saved.id : createUuid(),

    startedAt: saved && canReuse
      ? saved.startedAt
      : now,

    lastActivityAt: now,
    projectHash,
    pseudonymousUserId,
    ended: false,
    metadata,
    metadataSent,

    pageSeq: saved && canReuse
      ? (saved.pageSeq ?? 0)
      : 0,

    batchSeq: saved && canReuse
      ? (saved.batchSeq ?? 0)
      : 0,
  };

  let lastPersistedAt = now;

  // Cross-tab communication channel.
  let channel: BroadcastChannel | null = null;

  try {
    if (typeof BroadcastChannel === "function") {
      channel = new BroadcastChannel(
        `${config.syncChannelPrefix}${projectHash}`,
      );
    }
  } catch {
    channel = null;
  }

  // Send session updates to other tabs.
  const broadcast = (
    type: SyncMessage["type"],
  ): void => {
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
      // Ignore BroadcastChannel errors.
    }
  };

  // Check whether the current session has expired.
  const isSessionExpiredAt = (
    referenceNow: number,
  ): boolean => {
    return (
      current.ended === true ||
      referenceNow - current.startedAt >= effectiveMaxAgeMs ||
      referenceNow - current.lastActivityAt >=
        config.sessionIdleLimitMs
    );
  };

  // Merge session information received from another tab.
  const mergeRemoteSession = (
    remote: StoredSession,
    referenceNow = Date.now(),
  ): void => {
    if (current.ended) return;

    if (
      remote.projectHash &&
      remote.projectHash !== projectHash
    ) {
      return;
    }

    if (remote.ended && remote.id === current.id) {
      current.ended = true;
      return;
    }

    if (remote.ended) return;

    const remoteSameUser =
      (remote.pseudonymousUserId ?? undefined) ===
      (current.pseudonymousUserId ?? undefined);

    if (!remoteSameUser) return;

    const remoteExpired =
      referenceNow - remote.lastActivityAt >=
        config.sessionIdleLimitMs ||
      referenceNow - remote.startedAt >= effectiveMaxAgeMs;

    if (remoteExpired) return;

    // Update the same session.
    if (remote.id === current.id) {
      current.lastActivityAt = Math.max(
        current.lastActivityAt,
        remote.lastActivityAt,
      );

      current.pageSeq = Math.max(
        current.pageSeq ?? 0,
        remote.pageSeq ?? 0,
      );

      current.batchSeq = Math.max(
        current.batchSeq ?? 0,
        remote.batchSeq ?? 0,
      );

      current.metadataSent = Boolean(
        current.metadataSent || remote.metadataSent,
      );

      return;
    }

    // Resolve simultaneous session initialization.
    const withinWindow =
      Math.abs(remote.startedAt - current.startedAt) <=
      config.simultaneousInitWindowMs;

    const remoteWins =
      withinWindow &&
      (
        remote.startedAt < current.startedAt ||
        (
          remote.startedAt === current.startedAt &&
          remote.id < current.id
        )
      );

    if (remoteWins) {
      current = {
        ...current,
        id: remote.id,
        startedAt: remote.startedAt,

        lastActivityAt: Math.max(
          current.lastActivityAt,
          remote.lastActivityAt,
        ),

        pageSeq: Math.max(
          current.pageSeq ?? 0,
          remote.pageSeq ?? 0,
        ),

        batchSeq: Math.max(
          current.batchSeq ?? 0,
          remote.batchSeq ?? 0,
        ),

        metadataSent: Boolean(
          current.metadataSent || remote.metadataSent,
        ),
      };

      writeCookie(
        config.sessionCookieName,
        current.id,
        config.sessionIdleLimitMs / 1000,
      );
    }
  };

  // Read the latest session from browser storage.
  const syncFromStorage = (
    referenceNow = Date.now(),
  ): void => {
    const latest = readStoredSession(scopedKey);

    if (latest) {
      mergeRemoteSession(latest, referenceNow);
    }
  };

  // Save current session information.
  const persist = (
    notifyPeers = true,
  ): void => {
    if (current.ended) return;

    writeStoredSession(scopedKey, current);

    if (notifyPeers) {
      broadcast("session_update");
    }
  };

  // Listen for storage changes from other tabs.
  const onStorage = (
    event: StorageEvent,
  ): void => {
    if (
      event.key !== scopedKey ||
      !event.newValue
    ) {
      return;
    }

    const remote = parseStoredSession(event.newValue);

    if (remote) {
      mergeRemoteSession(remote);
    }
  };

  // Listen for BroadcastChannel messages.
  const onChannelMessage = (
    event: MessageEvent,
  ): void => {
    const data = event.data as Partial<SyncMessage> | null;

    if (
      !data ||
      data.projectHash !== projectHash ||
      data.senderTabId === tabId
    ) {
      return;
    }

    if (data.session) {
      mergeRemoteSession(data.session);
    }
  };

  // Register browser event listeners.
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    window.addEventListener("storage", onStorage);
  }

  if (channel) {
    channel.addEventListener(
      "message",
      onChannelMessage,
    );
  }

  // Save and synchronize the initial session.
  persist(true);
  syncFromStorage(now);

  // Remove event listeners and close the channel.
  const cleanupSync = (): void => {
    if (
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener(
        "storage",
        onStorage,
      );
    }

    if (channel) {
      channel.removeEventListener(
        "message",
        onChannelMessage,
      );

      try {
        channel.close();
      } catch {
        // Ignore channel close errors.
      }

      channel = null;
    }
  };

  // Return the ReplaySession interface.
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

    isExpired: (
      referenceNow = Date.now(),
    ) => {
      return isSessionExpiredAt(referenceNow);
    },

    // Update the last activity time.
    touch: () => {
      if (current.ended) return;

      const touchNow = Date.now();

      if (isSessionExpiredAt(touchNow)) {
        persist(true);
        return;
      }

      current.lastActivityAt = touchNow;

      if (
        current.lastActivityAt - lastPersistedAt >=
        config.sessionPersistIntervalMs
      ) {
        lastPersistedAt = current.lastActivityAt;

        syncFromStorage(touchNow);
        persist(true);
      }
    },

    // Manually persist the session.
    persist: () => {
      if (current.ended) return;

      syncFromStorage();

      lastPersistedAt = Date.now();

      persist(true);
    },

    // Update the pseudonymous user ID.
    setUserId: (
      nextUserId?: string,
    ) => {
      if (current.ended) return;

      current.pseudonymousUserId = nextUserId;

      lastPersistedAt = Date.now();

      persist(true);
    },

    // Mark metadata as sent.
    markMetadataSent: () => {
      current.metadataSent = true;

      lastPersistedAt = Date.now();

      persist(true);
    },

    // Get the current page sequence.
    getPageSeq: () => {
      return current.pageSeq ?? 0;
    },

    // Increment and save the page sequence.
    nextPageSeq: () => {
      if (current.ended) {
        return current.pageSeq ?? 0;
      }

      syncFromStorage();

      const next = (current.pageSeq ?? 0) + 1;

      current.pageSeq = next;
      current.lastActivityAt = Date.now();
      lastPersistedAt = current.lastActivityAt;

      persist(true);

      return next;
    },

    // Get the current batch sequence.
    getBatchSeq: () => {
      return current.batchSeq ?? 0;
    },

    // Increment and save the batch sequence.
    nextBatchSeq: () => {
      if (current.ended) {
        return current.batchSeq ?? 0;
      }

      syncFromStorage();

      const next = (current.batchSeq ?? 0) + 1;

      current.batchSeq = next;
      current.lastActivityAt = Date.now();
      lastPersistedAt = current.lastActivityAt;

      persist(true);

      return next;
    },

    // End the session and clean up resources.
    end: (
      options?: { clearVisitor?: boolean },
    ) => {
      if (current.ended) return;

      current.ended = true;

      broadcast("session_end");

      cleanupSync();

      const activeCookieSid = readCookie(
        config.sessionCookieName,
      );

      removeStoredSession(
        scopedKey,
        !activeCookieSid || activeCookieSid === current.id,
      );

      if (options?.clearVisitor) {
        clearVisitorId();
      }
    },
  };
}
