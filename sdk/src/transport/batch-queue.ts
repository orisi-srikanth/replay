import { createUuid } from "../session/session";
import {
  computeChunkByteLimit,
  computeSingleEventLimit,
  nextSafeChunkEnd,
  normalizeEventTimestamp,
  TRANSPORT_DEFAULTS,
  utf8ByteLength,
  type QueuedItem,
} from "./transport-utils";
import type { SessionMetadata } from "../session/metadata";
import type { IngestEventChunk, ReplayEvent } from "../types";

export interface PreparedBatch {
  items: QueuedItem[];
  body: string;
  byteLength: number;
  batchSeq: number;
}

export interface BatchQueueConfig {
  projectKey: string;
  batchSize: number;
  maxPayloadBytes: number;
  maxQueueBytes: number;
  getSessionId: () => string;
  getVisitorId?: () => string | undefined;
  getPageSeq?: () => number | undefined;
  sdkVersion?: string;
  getPseudonymousUserId: () => string | undefined;
  getSessionMetadata: () => SessionMetadata | undefined;
  isMetadataPending: () => boolean;
  allocateBatchSeq: () => number;
  getLastBatchSeq: () => number;
  onError: (error: Error) => void;
}

export class BatchQueue {
  private readonly queue: QueuedItem[] = [];
  private readonly inFlight = new Set<QueuedItem>();
  private queuedBytes = 0;
  private droppedItems = 0;
  private lastEventTimestamp = 0;

  constructor(private readonly config: BatchQueueConfig) {}

  get length(): number {
    return this.queue.length;
  }

  get bytes(): number {
    return this.queuedBytes;
  }

  get dropped(): number {
    return this.droppedItems;
  }

  recordDropped(count: number): void {
    this.droppedItems += count;
  }

  markInFlight(items: QueuedItem[]): void {
    for (let index = 0; index < items.length; index += 1) {
      this.inFlight.add(items[index]);
    }
  }

  unmarkInFlight(items: QueuedItem[]): void {
    for (let index = 0; index < items.length; index += 1) {
      this.inFlight.delete(items[index]);
    }
  }

  clear(): void {
    this.queue.length = 0;
    this.inFlight.clear();
    this.queuedBytes = 0;
  }

  enqueue(eventType: string, data: Record<string, unknown>, timestamp?: number): boolean {
    const eventId = createUuid();
    const safeTimestamp = normalizeEventTimestamp(timestamp, this.lastEventTimestamp);
    if (safeTimestamp > this.lastEventTimestamp) this.lastEventTimestamp = safeTimestamp;
    const isoTimestamp = new Date(safeTimestamp).toISOString();
    let serializedData: string;
    try {
      serializedData = JSON.stringify(data);
    } catch {
      this.droppedItems += 1;
      this.config.onError(new Error("Replay event payload could not be serialized."));
      return false;
    }

    const maxSingleEventChars = computeSingleEventLimit(this.config.maxPayloadBytes);
    const items: QueuedItem[] = [];
    if (utf8ByteLength(serializedData) <= maxSingleEventChars) {
      const event: ReplayEvent = {
        event_id: eventId,
        timestamp: isoTimestamp,
        event_type: eventType,
        data,
      };
      items.push({
        kind: "event",
        event,
        estimatedBytes: utf8ByteLength(serializedData) + eventType.length + 128,
        attempts: 0,
      });
    } else {
      const chunkMaxBytes = computeChunkByteLimit(maxSingleEventChars);
      const slices: string[] = [];
      let cursor = 0;
      while (cursor < serializedData.length) {
        const end = nextSafeChunkEnd(serializedData, cursor, chunkMaxBytes);
        slices.push(serializedData.slice(cursor, end));
        cursor = end;
      }
      for (let index = 0; index < slices.length; index += 1) {
        const slice = slices[index];
        items.push({
          kind: "chunk",
          chunk: {
            event_id: eventId,
            timestamp: isoTimestamp,
            event_type: eventType,
            chunk_index: index,
            total_chunks: slices.length,
            payload_chunk: slice,
          },
          estimatedBytes: utf8ByteLength(slice) + eventType.length + 192,
          attempts: 0,
        });
      }
    }

    const incomingBytes = items.reduce((sum, item) => sum + item.estimatedBytes, 0);
    if (this.queuedBytes + incomingBytes > this.config.maxQueueBytes) {
      this.droppedItems += items.length;
      this.config.onError(new Error("Replay buffer capacity reached; dropping incoming event."));
      return false;
    }
    this.queue.push(...items);
    this.queuedBytes += incomingBytes;
    return (
      this.queue.length >= this.config.batchSize ||
      this.queuedBytes >= Math.min(TRANSPORT_DEFAULTS.flushBytes, this.config.maxPayloadBytes)
    );
  }

  removeItems(items: QueuedItem[]): void {
    if (items.length === 0) return;
    const toRemove = new Set(items);
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const item = this.queue[index];
      if (toRemove.has(item)) {
        this.queue.splice(index, 1);
        this.inFlight.delete(item);
        this.queuedBytes = Math.max(0, this.queuedBytes - item.estimatedBytes);
      }
    }
  }

  nextBatch(maxBytes: number, skipInFlight = false, dropOversized = true): PreparedBatch | null {
    while (this.queue.length > 0) {
      const candidates = skipInFlight
        ? this.queue.filter((item) => !this.inFlight.has(item))
        : this.queue;
      if (candidates.length === 0) return null;
      const items: QueuedItem[] = [];
      let totalEstimate = this.config.isMetadataPending() ? 512 : 256;
      for (const item of candidates.slice(0, this.config.batchSize)) {
        if (items.length > 0 && totalEstimate + item.estimatedBytes > maxBytes) break;
        items.push(item);
        totalEstimate += item.estimatedBytes;
      }
      const previewSeq = this.config.getLastBatchSeq() + 1;
      const body = this.serialize(items, previewSeq);
      const byteLength = utf8ByteLength(body);
      if (byteLength <= maxBytes) {
        const batchSeq = this.config.allocateBatchSeq();
        const finalBody = batchSeq === previewSeq ? body : this.serialize(items, batchSeq);
        const finalBytes = batchSeq === previewSeq ? byteLength : utf8ByteLength(finalBody);
        if (finalBytes <= maxBytes || items.length === 1) {
          return { items, body: finalBody, byteLength: finalBytes, batchSeq };
        }
        const trimmed = items.slice(0, items.length - 1);
        const trimmedBody = this.serialize(trimmed, batchSeq);
        return { items: trimmed, body: trimmedBody, byteLength: utf8ByteLength(trimmedBody), batchSeq };
      }
      if (items.length === 1) {
        if (!dropOversized) return null;
        this.removeItems(items);
        this.droppedItems += 1;
        this.config.onError(new Error("A replay event exceeded the transport size limit."));
        continue;
      }
      let shrunk = items.slice(0, items.length - 1);
      while (shrunk.length > 1 && utf8ByteLength(this.serialize(shrunk, previewSeq)) > maxBytes) {
        shrunk = shrunk.slice(0, shrunk.length - 1);
      }
      const shrunkBody = this.serialize(shrunk, previewSeq);
      if (utf8ByteLength(shrunkBody) <= maxBytes) {
        const batchSeq = this.config.allocateBatchSeq();
        const finalBody = batchSeq === previewSeq ? shrunkBody : this.serialize(shrunk, batchSeq);
        return { items: shrunk, body: finalBody, byteLength: utf8ByteLength(finalBody), batchSeq };
      }
      if (!dropOversized) return null;
      this.removeItems([shrunk[0]]);
      this.droppedItems += 1;
      this.config.onError(new Error("A replay event exceeded the transport size limit."));
    }
    return null;
  }

  private serialize(items: QueuedItem[], _batchSeq: number): string {
    const events: ReplayEvent[] = [];
    const eventChunks: IngestEventChunk[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.kind === "event") events.push(item.event);
      else eventChunks.push(item.chunk);
    }
    const batch: Record<string, unknown> = {};
    if (events.length > 0) batch.events = events;
    if (eventChunks.length > 0) batch.event_chunks = eventChunks;
    const pseudonymousUserId = this.config.getPseudonymousUserId();
    if (pseudonymousUserId) batch.pseudonymous_user_id = pseudonymousUserId;
    const metadata = this.config.getSessionMetadata();
    if (this.config.isMetadataPending() && metadata) batch.session_metadata = metadata;
    return JSON.stringify(batch);
  }
}