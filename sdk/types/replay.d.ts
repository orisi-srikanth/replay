export type SessionStopReason = "logout" | "session_expired" | "recording_stopped";
export type ConsentState = "unknown" | "granted" | "denied";

export interface ReplaySdkOptions {
  projectKey?: string;
  apiBaseUrl?: string;
  userId?: string;
  batchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  maxPayloadBytes?: number;
  blockedSelectors?: string[];
  excludedPages?: string[];
  consent?: boolean | (() => boolean);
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
  q?: ArrayLike<unknown>[];
  getSessionId(): string | null;
}

declare global {
  interface Window {
    replay?: ReplayFunction;
    BrightconeReplay?: {
      start(options?: ReplaySdkOptions): void;
      stop(reason?: SessionStopReason): Promise<void>;
    };
  }
}
