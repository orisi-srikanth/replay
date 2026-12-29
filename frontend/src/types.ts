export interface User {
  id?: string;
  name: string;
  email: string;
}

export type MaskingMode = "strict" | "inputs" | "off";

export interface Project {
  id: string;
  name: string;
  url: string;
  allowedOrigins?: string[];
  industry: string;
  createdAt: string;
  projectKey?: string;
  keyPrefix?: string;
  isActive?: boolean;
  enabled?: boolean;
  sampleRate?: number;
  requireConsent?: boolean;
  maskingMode?: MaskingMode;
  maskSelectors?: string[];
  blockSelectors?: string[];
  phi?: boolean;
  retentionDays?: number;
  keyRotatedAt?: string | null;
}

export interface ProjectInput {
  name: string;
  url: string;
  allowedOrigins?: string[];
  industry: string;
  enabled?: boolean;
  sampleRate?: number;
  requireConsent?: boolean;
  maskingMode?: MaskingMode;
  maskSelectors?: string[];
  blockSelectors?: string[];
  phi?: boolean;
  retentionDays?: number;
}

export interface ProjectKeyStatus {
  projectId: string;
  keyPrefix: string;
  isActive: boolean;
  keyRotatedAt: string | null;
  keyAvailable: boolean;
  message: string;
  projectKey?: string;
}

export interface SessionSummary {
  session_id: string;
  pseudonymous_user_id?: string | null;
  started_at: string;
  duration_seconds: number;
  recording_status: "Recording" | "Completed" | "Interrupted" | "Failed";
  page_url: string | null;
  click_count: number;
  scroll_event_count: number;
  scroll_depth_percent: number;
  frustration_events: number;
  frustration_score?: number;
  total_event_count: number;
  device_category: string;
  browser_name: string;
  browser_version: string;
  os_name: string;
  os_version: string;
}

export interface MetadataBreakdown {
  name: string;
  version: string | null;
  sessions: number;
}

export interface RecordedEvent {
  timestamp: string;
  event_type: string;
  data: Record<string, unknown>;
}

export interface SessionDetail extends SessionSummary {
  events: RecordedEvent[];
  event_offset: number;
  has_more_events: boolean;
}

export interface ProjectAnalytics {
  total_sessions: number;
  total_page_views: number;
  average_session_duration_seconds: number;
  total_clicks: number;
  scroll_depth_percent: number;
  recent_sessions: SessionSummary[];
  session_trends: Array<{ date: string; sessions: number }>;
  most_visited_pages: Array<{ page_url: string; views: number }>;
  device_breakdown: MetadataBreakdown[];
  browser_breakdown: MetadataBreakdown[];
  operating_system_breakdown: MetadataBreakdown[];
}
