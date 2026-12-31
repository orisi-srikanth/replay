import crypto from "node:crypto";

const globalForBoot = globalThis as { __replayServerBootId?: string };

export function getServerBootId(): string {
  if (!globalForBoot.__replayServerBootId) {
    globalForBoot.__replayServerBootId = crypto.randomUUID();
  }
  return globalForBoot.__replayServerBootId;
}
