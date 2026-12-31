import {
  clearUnsentBatches,
  loadUnsentBatches,
  removeUnsentBatch,
  saveUnsentBatch,
} from "./batch-persistence";
import { BatchQueue, type PreparedBatch } from "./batch-queue";
import { GZIP_MIN_BYTES } from "../worker/compression";
import {
  createCompressionWorkerClient,
  type CompressionWorkerClient,
} from "../worker/compression-worker";
import {
  buildJsonFetchPayload,
  compressFetchPayload,
  sendSdkErrorReport,
  trySendBeaconPayload,
} from "./transport-sender";
import {
  assertIntegerRange,
  buildReplayHeaders,
  getRetryDelayMs,
  isRetryableStatus,
  JSON_CONTENT_TYPE,
  resolveBeaconEndpoint,
  resolveIngestionEndpoint,
  resolveSdkErrorEndpoint,
  SAFE_KEEPALIVE_BYTES,
  SDK_VERSION,
  TRANSPORT_BOUNDS,
  TRANSPORT_DEFAULTS,
  type QueuedItem,
  type ReplayEnvelopeMeta,
  type TransportOptions,
  type TransportStats,
} from "./transport-utils";

export {
  BEACON_CONTENT_TYPE,
  buildReplayHeaders,
  getRetryDelayMs,
  resolveBeaconEndpoint,
  resolveIngestionEndpoint,
  resolveSdkErrorEndpoint,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  SAFE_KEEPALIVE_BYTES,
  SCHEMA_VERSION,
  TRANSPORT_BOUNDS,
  TRANSPORT_DEFAULTS,
  type ReplayEnvelopeMeta,
  type TransportOptions,
  type TransportStats,
} from "./transport-utils";

const MAX_SDK_ERROR_REPORTS = 5;

export class EventTransport {
  private readonly endpoint: string;
  private readonly sdkErrorEndpoint: string;
  private readonly buffer: BatchQueue;
  private readonly managePageExit: boolean;
  private readonly persistUnsent: boolean;
  private readonly workerClient: CompressionWorkerClient;
  private timer: number | undefined;
  private retryTimer: number | undefined;
  private retryResolve: (() => void) | null = null;
  private flushPromise: Promise<void> | null = null;
  private disposed = false;
  private discarded = false;
  private metadataPending: boolean;
  private failedBatches = 0;
  private sdkErrorReportsSent = 0;
  private localBatchSeq = 0;
  private lastBatchSeq = 0;

  constructor(private readonly options: TransportOptions) {
    assertIntegerRange("batchSize", options.batchSize, TRANSPORT_BOUNDS.batchSize);
    assertIntegerRange("flushIntervalMs", options.flushIntervalMs, TRANSPORT_BOUNDS.flushIntervalMs);
    assertIntegerRange("maxRetries", options.maxRetries, TRANSPORT_BOUNDS.maxRetries);
    assertIntegerRange("maxPayloadBytes", options.maxPayloadBytes, TRANSPORT_BOUNDS.maxPayloadBytes);
    const maxQueueBytes = options.maxQueueBytes ?? TRANSPORT_DEFAULTS.maxQueueBytes;
    assertIntegerRange("maxQueueBytes", maxQueueBytes, TRANSPORT_BOUNDS.maxQueueBytes);

    this.metadataPending = options.sessionMetadata !== undefined;
    this.managePageExit = options.managePageExit ?? true;
    this.persistUnsent = options.persistUnsentBatches ?? false;
    this.endpoint = resolveIngestionEndpoint(options.apiBaseUrl);
    this.sdkErrorEndpoint = resolveSdkErrorEndpoint(options.apiBaseUrl);
    this.workerClient = createCompressionWorkerClient();
    this.buffer = new BatchQueue({
      projectKey: options.projectKey,
      batchSize: options.batchSize,
      maxPayloadBytes: options.maxPayloadBytes,
      maxQueueBytes,
      getSessionId: () => this.getActiveSessionId(),
      getVisitorId: () => this.options.visitorId,
      getPageSeq: this.options.getPageSeq,
      sdkVersion: this.options.sdkVersion,
      getPseudonymousUserId: () => this.options.pseudonymousUserId,
      getSessionMetadata: () => this.options.sessionMetadata,
      isMetadataPending: () => this.metadataPending,
      allocateBatchSeq: () => this.allocateBatchSeq(),
      getLastBatchSeq: () => this.lastBatchSeq,
      onError: (error) => this.options.onError(error),
    });

    this.timer = window.setInterval(() => {
      void this.flush();
    }, options.flushIntervalMs);
    if (this.managePageExit) {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      window.addEventListener("pagehide", this.onPageHide);
    }
    if (this.persistUnsent) {
      this.recoverPersistedBatches();
    }
  }

  private getActiveSessionId(): string {
    return this.options.getSessionId ? this.options.getSessionId() : this.options.sessionId;
  }

  private buildEnvelopeMeta(sessionId: string, batchSeq: number): ReplayEnvelopeMeta {
    return {
      projectKey: this.options.projectKey,
      sessionId,
      visitorId: this.options.visitorId,
      pageSeq: this.options.getPageSeq?.(),
      batchSeq,
      sdkVersion: this.options.sdkVersion ?? SDK_VERSION,
      clientTs: Date.now(),
      pageUrl: typeof window !== "undefined" ? window.location.href : undefined,
    };
  }

  private reportError(stage: string, message: string, status?: number): void {
    if (this.discarded || this.sdkErrorReportsSent >= MAX_SDK_ERROR_REPORTS) return;
    this.sdkErrorReportsSent += 1;
    sendSdkErrorReport(this.sdkErrorEndpoint, {
      projectKey: this.options.projectKey,
      sdkVersion: this.options.sdkVersion ?? SDK_VERSION,
      stage,
      message,
      status,
    });
  }

  private recoverPersistedBatches(): void {
    const recovered = loadUnsentBatches(this.options.projectKey, this.getActiveSessionId());
    for (let index = 0; index < recovered.length; index += 1) {
      const record = recovered[index];
      if (record.batchSeq > this.lastBatchSeq) this.lastBatchSeq = record.batchSeq;
      void this.replayPersistedBatch(record.sessionId, record.batchSeq, record.body, record.byteLength);
    }
  }

  private async replayPersistedBatch(
    sessionId: string,
    batchSeq: number,
    body: string,
    byteLength: number,
  ): Promise<void> {
    if (this.discarded || this.disposed) return;
    const meta = this.buildEnvelopeMeta(sessionId, batchSeq);
    const status = await this.sendWithRetries([], body, byteLength, false, meta);
    if (this.discarded) return;
    if (status === "sent" || status === "rejected") {
      removeUnsentBatch(this.options.projectKey, sessionId, batchSeq);
    }
  }

  getStats(): TransportStats {
    return {
      queuedItems: this.buffer.length,
      queuedBytes: this.buffer.bytes,
      failedBatches: this.failedBatches,
      droppedItems: this.buffer.dropped,
    };
  }

  getLastBatchSeq(): number {
    return this.lastBatchSeq;
  }

  private allocateBatchSeq(): number {
    const candidate = this.options.nextBatchSeq
      ? this.options.nextBatchSeq()
      : ++this.localBatchSeq;
    const next = candidate > this.lastBatchSeq ? candidate : this.lastBatchSeq + 1;
    this.lastBatchSeq = next;
    return next;
  }

  setPseudonymousUserId(pseudonymousUserId?: string): void {
    this.options.pseudonymousUserId = pseudonymousUserId;
  }

  enqueue(eventType: string, data: Record<string, unknown>, timestamp = Date.now()): void {
    if (this.disposed) return;
    if (this.buffer.enqueue(eventType, data, timestamp)) {
      void this.flush();
    }
  }

  async flush(useBeacon = false): Promise<void> {
    if (this.discarded) return;
    if (this.disposed && !useBeacon) return;
    if (this.buffer.length === 0) return;
    return this.runFlush(useBeacon);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    if (this.retryResolve) {
      const resolve = this.retryResolve;
      this.retryResolve = null;
      resolve();
    }
  }

  private waitForRetry(attempt: number): Promise<void> {
    return new Promise<void>((resolve) => {
      this.retryResolve = resolve;
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = undefined;
        this.retryResolve = null;
        resolve();
      }, getRetryDelayMs(attempt));
    });
  }

  private cleanupListeners(): void {
    if (this.timer !== undefined) {
      window.clearInterval(this.timer);
      this.timer = undefined;
    }
    this.clearRetryTimer();
    if (this.managePageExit) {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      window.removeEventListener("pagehide", this.onPageHide);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cleanupListeners();
    try {
      await this.runFlush(false);
      if (!this.discarded && this.buffer.length > 0) {
        await this.runFlush(false);
      }
    } finally {
      this.workerClient.dispose();
    }
  }

  discardAndDispose(): Promise<void> {
    if (this.disposed && this.discarded) return Promise.resolve();
    this.disposed = true;
    this.discarded = true;
    this.cleanupListeners();
    this.workerClient.dispose();
    if (this.persistUnsent) clearUnsentBatches(this.options.projectKey);
    this.buffer.clear();
    return Promise.resolve();
  }

  private runFlush(useBeacon: boolean): Promise<void> {
    if (this.flushPromise) {
      if (useBeacon) this.flushRemainingViaBeacon();
      return this.flushPromise;
    }
    const pending = (async (): Promise<void> => {
      try {
        await this.flushPending(useBeacon);
      } finally {
        this.flushPromise = null;
      }
    })();
    this.flushPromise = pending;
    return pending;
  }

  private trySendBeacon(batch: PreparedBatch): boolean {
    const meta = this.buildEnvelopeMeta(this.getActiveSessionId(), batch.batchSeq);
    const beaconEndpoint = resolveBeaconEndpoint(this.options.apiBaseUrl, meta);
    return trySendBeaconPayload(beaconEndpoint, batch.body, batch.byteLength, this.discarded);
  }

  private persistBatch(batch: PreparedBatch): void {
    if (!this.persistUnsent || this.discarded) return;
    saveUnsentBatch(this.options.projectKey, this.getActiveSessionId(), batch.batchSeq, batch.body);
  }

  private clearPersistedBatch(batchSeq: number): void {
    if (!this.persistUnsent) return;
    removeUnsentBatch(this.options.projectKey, this.getActiveSessionId(), batchSeq);
  }

  private dispatchKeepaliveFallback(batch: PreparedBatch): void {
    if (this.discarded || batch.byteLength === 0 || batch.byteLength > SAFE_KEEPALIVE_BYTES || typeof fetch !== "function") {
      this.persistBatch(batch);
      return;
    }
    this.persistBatch(batch);
    this.buffer.markInFlight(batch.items);
    const meta = this.buildEnvelopeMeta(this.getActiveSessionId(), batch.batchSeq);
    try {
      void fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": JSON_CONTENT_TYPE,
          ...buildReplayHeaders(meta),
        },
        body: batch.body,
        credentials: "omit",
        keepalive: true,
      }).then(
        (response) => {
          if (this.discarded) { this.buffer.unmarkInFlight(batch.items); return; }
          if (response.ok) {
            this.clearPersistedBatch(batch.batchSeq);
            this.markMetadataSent();
            this.buffer.removeItems(batch.items);
            return;
          }
          void response.body?.cancel?.().catch(() => {});
          if (!isRetryableStatus(response.status)) {
            this.clearPersistedBatch(batch.batchSeq);
            this.failedBatches += 1;
            this.buffer.recordDropped(batch.items.length);
            this.buffer.removeItems(batch.items);
            this.reportError("keepalive_rejected", "Batch rejected by collector", response.status);
            this.options.onError(new Error(`Replay ingestion rejected a batch (${response.status}).`));
            return;
          }
          this.buffer.unmarkInFlight(batch.items);
        },
        () => { this.buffer.unmarkInFlight(batch.items); },
      );
    } catch {
      this.buffer.unmarkInFlight(batch.items);
    }
  }

  private flushRemainingViaBeacon(): void {
    const batchLimit = Math.min(SAFE_KEEPALIVE_BYTES, this.options.maxPayloadBytes);
    while (!this.discarded) {
      const batch = this.buffer.nextBatch(batchLimit, true, false);
      if (!batch) return;
      if (this.trySendBeacon(batch)) {
        this.markMetadataSent();
        this.buffer.removeItems(batch.items);
        continue;
      }
      this.dispatchKeepaliveFallback(batch);
      return;
    }
  }

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") void this.flush(true);
  };

  private readonly onPageHide = (): void => {
    void this.flush(true);
  };

  private markMetadataSent(): void {
    if (!this.metadataPending) return;
    this.metadataPending = false;
    this.options.onSessionMetadataSent?.();
  }

  private async flushPending(useBeacon: boolean): Promise<void> {
    const keepaliveLimit = Math.min(SAFE_KEEPALIVE_BYTES, this.options.maxPayloadBytes);
    while (this.buffer.length > 0 && !this.discarded) {
      let isKeepaliveBatch = useBeacon;
      let batch = this.buffer.nextBatch(
        useBeacon ? keepaliveLimit : this.options.maxPayloadBytes,
        true,
        !useBeacon || keepaliveLimit >= this.options.maxPayloadBytes,
      );
      if (!batch && useBeacon && keepaliveLimit < this.options.maxPayloadBytes) {
        isKeepaliveBatch = false;
        batch = this.buffer.nextBatch(this.options.maxPayloadBytes, true, true);
      }
      if (!batch) return;
      if (isKeepaliveBatch && this.trySendBeacon(batch)) {
        this.markMetadataSent();
        this.buffer.removeItems(batch.items);
        continue;
      }
      const meta = this.buildEnvelopeMeta(this.getActiveSessionId(), batch.batchSeq);
      this.buffer.markInFlight(batch.items);
      let status: "sent" | "rejected" | "dropped";
      try {
        status = await this.sendWithRetries(batch.items, batch.body, batch.byteLength, isKeepaliveBatch, meta);
      } finally {
        this.buffer.unmarkInFlight(batch.items);
      }
      if (status === "sent") {
        this.clearPersistedBatch(batch.batchSeq);
        this.markMetadataSent();
      } else if (status === "dropped" && !this.discarded && this.persistUnsent) {
        this.persistBatch(batch);
      }
      if (!this.discarded && (status === "dropped" || status === "rejected")) {
        this.buffer.recordDropped(batch.items.length);
      }
      this.buffer.removeItems(batch.items);
    }
  }

  private async sendWithRetries(
    items: QueuedItem[],
    body: string,
    byteLength: number,
    allowKeepalive: boolean,
    meta: ReplayEnvelopeMeta,
  ): Promise<"sent" | "rejected" | "dropped"> {
    const extraHeaders = buildReplayHeaders(meta);
    const useKeepalive = allowKeepalive && byteLength <= SAFE_KEEPALIVE_BYTES;
    const prepared = useKeepalive || byteLength <= GZIP_MIN_BYTES
      ? buildJsonFetchPayload(body, byteLength, useKeepalive, extraHeaders)
      : await compressFetchPayload(body, byteLength, this.workerClient, extraHeaders);

    let lastError: Error | undefined;
    let lastStatus: number | undefined;
    for (let attempt = 0; attempt <= this.options.maxRetries; attempt += 1) {
      if (this.discarded) return "dropped";
      for (const item of items) item.attempts += 1;
      try {
        const response = await fetch(this.endpoint, {
          method: "POST",
          headers: prepared.headers,
          body: prepared.body,
          credentials: "omit",
          keepalive: prepared.keepalive,
        });
        if (response.ok) return "sent"; // 204 No Content is ok === true
        lastStatus = response.status;
        void response.body?.cancel?.().catch(() => {});
        if (!isRetryableStatus(response.status)) {
          this.failedBatches += 1;
          this.reportError("ingest_rejected", "Batch rejected by collector", response.status);
          this.options.onError(new Error(`Replay ingestion rejected a batch (${response.status}).`));
          return "rejected";
        }
        lastError = new Error(`Replay ingestion temporarily failed (${response.status}).`);
      } catch {
        lastStatus = undefined;
        lastError = new Error("Replay ingestion could not reach the API.");
      }
      if (this.discarded) return "dropped";
      if (attempt >= this.options.maxRetries || this.disposed) break;
      await this.waitForRetry(attempt);
      if (this.discarded || this.disposed) break;
    }

    if (this.discarded) return "dropped";
    this.failedBatches += 1;
    this.reportError("ingest_retry_exhausted", lastError?.message ?? "retry limit reached", lastStatus);
    this.options.onError(lastError ?? new Error("Replay ingestion retry limit was reached."));
    return "dropped";
  }
}