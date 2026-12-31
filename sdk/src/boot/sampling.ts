import { clearVisitorId, getOrCreateVisitorId } from "../session/session";

export { clearVisitorId, getOrCreateVisitorId };

export interface PrivacySignalStatus {
  dnt: boolean;
  gpc: boolean;
  blocked: boolean;
}

export function checkPrivacySignals(): PrivacySignalStatus {
  if (typeof navigator === "undefined") {
    return { dnt: false, gpc: false, blocked: false };
  }
  const win = typeof window !== "undefined"
    ? (window as Window & { doNotTrack?: string | null })
    : undefined;
  const nav = navigator as Navigator & {
    msDoNotTrack?: string | null;
    globalPrivacyControl?: boolean;
  };
  const dntRaw = nav.doNotTrack ?? win?.doNotTrack ?? nav.msDoNotTrack ?? "";
  const dnt = dntRaw === "1" || dntRaw === "yes";
  const gpc = nav.globalPrivacyControl === true;
  return {
    dnt,
    gpc,
    blocked: dnt || gpc,
  };
}

function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function samplingBucket(visitorId: string, projectKey: string): number {
  return fnv1a32(`${projectKey}:${visitorId}`) / 0x100000000;
}

export function isSampledIn(
  visitorId: string,
  projectKey: string,
  sampleRate: number,
): boolean {
  if (typeof sampleRate !== "number" || !Number.isFinite(sampleRate)) return false;
  if (sampleRate <= 0) return false;
  if (sampleRate >= 1) return true;
  return samplingBucket(visitorId, projectKey) < sampleRate;
}

export function resetVisitorIdForTesting(): void {
  clearVisitorId();
}
