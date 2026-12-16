import { createUuid } from "./session";
import type { SessionMetadata } from "./metadata";
import type { ReplayEvent } from "./types";

interface TransportOptions {
  projectKey: string;
  sessionId: string;
  apiBaseUrl: string;
  batchSize: number;
  flushIntervalMs: number;
  maxRetries: number;
  maxPayloadBytes: number;
  sessionMetadata?: SessionMetadata;
  onSessionMetadataSent?: () => void;
  onError: (error: Error) => void;
}

interface QueuedEvent extends ReplayEvent {
  attempts: number;
}

export class EventTransport {
  private readonly endpoint: string;
  private readonly queue: QueuedEvent[] = [];
  private timer: number | undefined;
  private flushPromise: Promise<void> | null = null;
  private disposed = false;
  private metadataPending: boolean;

  constructor(private readonly options: TransportOptions) {
    this.metadataPending = options.sessionMetadata !== undefined;
    this.endpoint = `${options.apiBaseUrl.replace(/\/+$/, "")}/ingest/events`;
    this.timer = window.setInterval(() => {
      void this.flush();
    }, options.flushIntervalMs);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("pagehide", this.onPageHide);
  }

  enqueue(eventType: string, data: Record<string, unknown>, timestamp = Date.now()): void {
    if (this.disposed) return;
    const queuedEvent: QueuedEvent = {
      event_id: createUuid(),
      timestamp: new Date(timestamp).toISOString(),
      event_type: eventType,
      data,
      attempts: 0,
    };
    this.queue.push(queuedEvent);
    const estimatedBytes = new Blob([this.serialize([queuedEvent])]).size;
    if (
      this.queue.length >= this.options.batchSize ||
      estimatedBytes >= Math.min(48_000, this.options.maxPayloadBytes)
    ) {
      void this.flush();
    }
  }

  async flush(useBeacon = false): Promise<void> {
    if (this.disposed && !useBeacon) return;
    if (this.flushPromise) return this.flushPromise;
    this.flushPromise = this.flushPending(useBeacon).finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== undefined) window.clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("pagehide", this.onPageHide);
    await this.flush(true);
  }

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") void this.flush(true);
  };

  private readonly onPageHide = (): void => {
    void this.flush(true);
  };

  private nextBatch(): { events: QueuedEvent[]; body: string } | null {
    while (this.queue.length > 0) {
      const events: QueuedEvent[] = [];
      for (const event of this.queue.slice(0, this.options.batchSize)) {
        const candidate = [...events, event];
        const body = this.serialize(candidate);
        if (new Blob([body]).size > this.options.maxPayloadBytes) {
          if (events.length === 0) {
            this.queue.shift();
            this.options.onError(new Error("A replay event exceeded the transport size limit."));
          }
          break;
        }
        events.push(event);
      }
      if (events.length > 0) return { events, body: this.serialize(events) };
    }
    return null;
  }

  private serialize(events: QueuedEvent[]): string {
    const batch: Record<string, unknown> = {
      project_key: this.options.projectKey,
      session_id: this.options.sessionId,
      events: events.map(({ attempts: _attempts, ...event }) => event),
    };
    if (this.metadataPending && this.options.sessionMetadata) {
      batch.session_metadata = this.options.sessionMetadata;
    }
    return JSON.stringify(batch);
  }

  private markMetadataSent(): void {
    if (!this.metadataPending) return;
    this.metadataPending = false;
    this.options.onSessionMetadataSent?.();
  }

  private async flushPending(useBeacon: boolean): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.nextBatch();
      if (!batch) return;
      if (useBeacon && typeof navigator.sendBeacon === "function") {
        const beaconBody = new Blob([batch.body], { type: "text/plain;charset=UTF-8" });
        if (beaconBody.size <= 60_000) {
          const queued = navigator.sendBeacon(this.endpoint, beaconBody);
          if (queued) {
            this.markMetadataSent();
            this.queue.splice(0, batch.events.length);
            continue;
          }
        }
      }
      const sent = await this.sendWithRetries(batch.events, batch.body);
      if (sent === "retry") return;
      if (sent === "sent") this.markMetadataSent();
      if (sent === "dropped") {
        this.queue.splice(0, batch.events.length);
        continue;
      }
      this.queue.splice(0, batch.events.length);
    }
  }

  private async sendWithRetries(
    events: QueuedEvent[],
    body: string,
  ): Promise<"sent" | "rejected" | "dropped" | "retry"> {
    let response: Response | undefined;
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.options.maxRetries; attempt += 1) {
      try {
        response = await fetch(this.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          credentials: "omit",
          keepalive: true,
        });
        if (response.ok) return "sent";
        if (response.status < 500 && response.status !== 429) {
          this.options.onError(
            new Error(`Replay ingestion rejected a batch (${response.status}).`),
          );
          return "rejected";
        }
        lastError = new Error(`Replay ingestion temporarily failed (${response.status}).`);
      } catch {
        lastError = new Error("Replay ingestion could not reach the API.");
      }
      if (attempt < this.options.maxRetries) {
        await new Promise((resolve) => {
          window.setTimeout(resolve, Math.min(250 * 2 ** attempt, 4_000));
        });
      }
    }

    for (const event of events) event.attempts += 1;
    if (events.every((event) => event.attempts > this.options.maxRetries)) {
      this.options.onError(
        lastError ?? new Error("Replay ingestion retry limit was reached."),
      );
      return "dropped";
    }
    return "retry";
  }
}
