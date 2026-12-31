export type SessionStopReason = "logout" | "session_expired" | "recording_stopped";

export type ConsentState = "unknown" | "granted" | "denied";

export type MaskingMode = "strict" | "inputs" | "off";

export interface RemoteProjectConfig {
  enabled: boolean;
  sampleRate?: number;
  allowUpgrade?: boolean;
  respectDnt?: boolean;
  requireConsent?: boolean;
  maskingMode?: MaskingMode;
  maskAllInputs?: boolean;
  maskSelectors?: string[];
  phi?: boolean;
  networkMonitoring?: boolean;
  webVitals?: boolean;
  excessiveScroll?: {
    directionChanges?: number;
    windowMs?: number;
    minDistancePx?: number;
    cooldownMs?: number;
  };
  quickBack?: {
    windowMs?: number;
    cooldownMs?: number;
  };
  blockedSelectors?: string[];
  excludedPages?: string[];
  batchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  maxPayloadBytes?: number;
  maxSessionDurationMs?: number;
}

export interface ReplaySdkOptions {
  projectKey?: string;
  apiBaseUrl?: string;
  userId?: string;
  batchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  maxPayloadBytes?: number;
  blockedSelectors?: string[];
  maskSelectors?: string[];
  excludedPages?: string[];
  consent?: boolean | (() => boolean);
  requireConsent?: boolean;
  maskingMode?: MaskingMode;
  phi?: boolean;
  remoteConfig?: boolean;
  configTimeoutMs?: number;
  sampleRate?: number;
  allowUpgrade?: boolean;
  respectDnt?: boolean;
  maskAllInputs?: boolean;
  networkMonitoring?: boolean;
  webVitals?: boolean;
  rageClick?: {
    threshold?: number;
    intervalMs?: number;
    radiusPx?: number;
  };
  deadClick?: {
    responseWindowMs?: number;
  };
  excessiveScroll?: {
    directionChanges?: number;
    windowMs?: number;
    minDistancePx?: number;
    cooldownMs?: number;
  };
  quickBack?: {
    windowMs?: number;
    cooldownMs?: number;
  };
  onError?: (error: Error) => void;
}

export type ReplayCommandName =
  | "identify"
  | "event"
  | "set"
  | "consent"
  | "upgrade"
  | "start"
  | "stop"
  | "getSessionId";

export type ReplayQueuedCommand = ArrayLike<unknown>;

export interface ReplayFunction {
  (command: "identify", userId: string, properties?: Record<string, unknown>): void;
  (command: "event", eventName: string, properties?: Record<string, unknown>): void;
  (command: "set", key: string, value: unknown): void;
  (command: "consent", granted: boolean): void;
  (command: "upgrade", reason: string): void;
  (command: "start", options?: ReplaySdkOptions): void;
  (command: "stop", reason?: SessionStopReason): Promise<void>;
  (command: "getSessionId"): string | null;
  (command: string, ...args: unknown[]): unknown;
  q?: ReplayQueuedCommand[];
  getSessionId(): string | null;
}

export interface ReplayEvent {
  event_id: string;
  timestamp: string;
  event_type: string;
  data: Record<string, unknown>;
}

export interface IngestEventChunk {
  event_id: string;
  timestamp: string;
  event_type: string;
  chunk_index: number;
  total_chunks: number;
  payload_chunk: string;
}

export type { SessionMetadata } from "./session/metadata";

export interface ClickObservation {
  element: Element;
  x: number;
  y: number;
  timestamp: number;
  interactive: boolean;
}
