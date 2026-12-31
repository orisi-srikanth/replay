import { hashScope } from "../session/session-storage";

export const UNSENT_BATCH_KEY_PREFIX = "rp_unsent_";
export const MAX_UNSENT_STORAGE_BYTES = 1_000_000;
export const MAX_UNSENT_BATCHES = 50;
export const UNSENT_BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

export interface PersistedBatchRecord {
  sessionId: string;
  batchSeq: number;
  body: string;
  byteLength: number;
  savedAt: number;
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function buildStorageKey(projectKey: string): string {
  return `${UNSENT_BATCH_KEY_PREFIX}${hashScope(projectKey)}`;
}

function utf8Bytes(value: string): number {
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length;
}

function isValidRecord(raw: unknown, now: number): raw is PersistedBatchRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.sessionId !== "string" ||
    !record.sessionId ||
    typeof record.batchSeq !== "number" ||
    !Number.isInteger(record.batchSeq) ||
    record.batchSeq < 1 ||
    typeof record.body !== "string" ||
    record.body.length === 0 ||
    typeof record.byteLength !== "number" ||
    !Number.isFinite(record.byteLength) ||
    record.byteLength <= 0 ||
    typeof record.savedAt !== "number" ||
    !Number.isFinite(record.savedAt)
  ) {
    return false;
  }
  if (now - record.savedAt >= UNSENT_BATCH_MAX_AGE_MS || record.savedAt > now + 60_000) {
    return false;
  }
  return true;
}

function readAllRecords(projectKey: string, now: number): PersistedBatchRecord[] {
  const storage = getSessionStorageSafe();
  if (!storage) return [];
  const key = buildStorageKey(projectKey);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return [];
  }
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage cleanup error.
    }
    return [];
  }
  if (!Array.isArray(parsed)) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage cleanup error.
    }
    return [];
  }
  const valid: PersistedBatchRecord[] = [];
  let totalBytes = 0;
  for (let index = 0; index < parsed.length; index += 1) {
    const entry = parsed[index];
    if (!isValidRecord(entry, now)) continue;
    if (totalBytes + entry.byteLength > MAX_UNSENT_STORAGE_BYTES) continue;
    valid.push(entry);
    totalBytes += entry.byteLength;
  }
  return valid;
}

function writeAllRecords(projectKey: string, records: PersistedBatchRecord[]): boolean {
  const storage = getSessionStorageSafe();
  if (!storage) return false;
  const key = buildStorageKey(projectKey);
  if (records.length === 0) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
    return true;
  }
  const next = records.slice();
  while (next.length > 0) {
    const serialized = JSON.stringify(next);
    if (utf8Bytes(serialized) <= MAX_UNSENT_STORAGE_BYTES) {
      try {
        storage.setItem(key, serialized);
        return true;
      } catch {
        // QuotaExceededError: drop the oldest batch and retry.
        next.shift();
        continue;
      }
    }
    next.shift();
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
  return false;
}

export function saveUnsentBatch(
  projectKey: string,
  sessionId: string,
  batchSeq: number,
  body: string,
  now = Date.now(),
): boolean {
  if (!projectKey || !sessionId || !body || !Number.isInteger(batchSeq) || batchSeq < 1) {
    return false;
  }
  const byteLength = utf8Bytes(body);
  if (byteLength > MAX_UNSENT_STORAGE_BYTES) return false;

  const existing = readAllRecords(projectKey, now).filter(
    (entry) => !(entry.sessionId === sessionId && entry.batchSeq === batchSeq),
  );
  existing.push({ sessionId, batchSeq, body, byteLength, savedAt: now });
  existing.sort((a, b) => a.batchSeq - b.batchSeq);

  while (existing.length > MAX_UNSENT_BATCHES) {
    existing.shift();
  }
  let total = existing.reduce((sum, entry) => sum + entry.byteLength, 0);
  while (existing.length > 1 && total > MAX_UNSENT_STORAGE_BYTES) {
    const removed = existing.shift();
    total -= removed ? removed.byteLength : 0;
  }
  return writeAllRecords(projectKey, existing);
}

export function loadUnsentBatches(
  projectKey: string,
  sessionId: string,
  now = Date.now(),
): PersistedBatchRecord[] {
  if (!projectKey || !sessionId) return [];
  const all = readAllRecords(projectKey, now);
  const matched = all
    .filter((entry) => entry.sessionId === sessionId)
    .sort((a, b) => a.batchSeq - b.batchSeq);
  if (all.length !== matched.length) {
    // Prune stale/other-session records belonging to this project key on read.
    writeAllRecords(projectKey, matched);
  }
  return matched;
}

export function removeUnsentBatch(
  projectKey: string,
  sessionId: string,
  batchSeq: number,
  now = Date.now(),
): void {
  if (!projectKey || !sessionId) return;
  const remaining = readAllRecords(projectKey, now).filter(
    (entry) => !(entry.sessionId === sessionId && entry.batchSeq === batchSeq),
  );
  writeAllRecords(projectKey, remaining);
}

export function clearUnsentBatches(projectKey: string): void {
  if (!projectKey) return;
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(buildStorageKey(projectKey));
  } catch {
    // Ignore storage errors.
  }
}
