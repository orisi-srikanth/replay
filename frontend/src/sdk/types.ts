export interface ReplaySdkOptions {
  projectKey?: string;
  apiBaseUrl?: string;
  batchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  maxPayloadBytes?: number;
  blockedSelectors?: string[];
  excludedPages?: string[];
  consent?: boolean | (() => boolean);
  rageClick?: {
    threshold?: number;
    intervalMs?: number;
    radiusPx?: number;
  };
  deadClick?: {
    responseWindowMs?: number;
  };
  onError?: (error: Error) => void;
}

export interface ReplayEvent {
  event_id: string;
  timestamp: string;
  event_type: string;
  data: Record<string, unknown>;
}

export type { SessionMetadata } from "./metadata";

export interface ClickObservation {
  element: Element;
  x: number;
  y: number;
  timestamp: number;
  interactive: boolean;
}
