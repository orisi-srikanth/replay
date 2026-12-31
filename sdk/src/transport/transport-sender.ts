import { compressPayload } from "../worker/compression";
import type { CompressionWorkerClient } from "../worker/compression-worker";
import {
  BEACON_CONTENT_TYPE,
  GZIP_CONTENT_ENCODING,
  JSON_CONTENT_TYPE,
  SAFE_KEEPALIVE_BYTES,
} from "./transport-utils";

export interface PreparedFetchPayload {
  headers: Record<string, string>;
  body: BodyInit;
  payloadBytes: number;
  keepalive: boolean;
}

export function trySendBeaconPayload(
  beaconEndpoint: string,
  body: string,
  byteLength: number,
  discarded: boolean,
): boolean {
  if (
    discarded ||
    typeof body !== "string" ||
    byteLength === 0 ||
    byteLength > SAFE_KEEPALIVE_BYTES ||
    typeof navigator.sendBeacon !== "function"
  ) {
    return false;
  }
  try {
    const beaconBody = new Blob([body], { type: BEACON_CONTENT_TYPE });
    if (beaconBody.size === 0 || beaconBody.size > SAFE_KEEPALIVE_BYTES) return false;
    return navigator.sendBeacon(beaconEndpoint, beaconBody);
  } catch {
    return false;
  }
}

export function buildJsonFetchPayload(
  body: string,
  byteLength: number,
  keepalive: boolean,
  extraHeaders: Record<string, string> = {},
): PreparedFetchPayload {
  return {
    headers: { "Content-Type": JSON_CONTENT_TYPE, ...extraHeaders },
    body,
    payloadBytes: byteLength,
    keepalive,
  };
}

export async function compressFetchPayload(
  body: string,
  byteLength: number,
  workerClient: CompressionWorkerClient,
  extraHeaders: Record<string, string> = {},
): Promise<PreparedFetchPayload> {
  const compression = await compressPayload(body, {
    workerCompress: workerClient.isAvailable()
      ? (bytes) => workerClient.compress(bytes)
      : undefined,
  });
  if (compression.compressed && compression.body instanceof Uint8Array) {
    return {
      headers: {
        "Content-Type": JSON_CONTENT_TYPE,
        "Content-Encoding": GZIP_CONTENT_ENCODING,
        ...extraHeaders,
      },
      body: compression.body as unknown as BodyInit,
      payloadBytes: compression.byteLength,
      keepalive: false,
    };
  }
  return buildJsonFetchPayload(body, byteLength, false, extraHeaders);
}

export function sendSdkErrorReport(
  endpoint: string,
  payload: {
    projectKey: string;
    sdkVersion: string;
    stage: string;
    message: string;
    status?: number;
  },
): void {
  try {
    const body = JSON.stringify({
      project_key: payload.projectKey,
      sdk_version: payload.sdkVersion,
      stage: payload.stage,
      message: payload.message.slice(0, 300),
      status: payload.status,
      ts: Date.now(),
    });
    if (typeof fetch === "function") {
      void fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": JSON_CONTENT_TYPE },
        body,
        credentials: "omit",
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Telemetry must never throw into host site.
  }
}