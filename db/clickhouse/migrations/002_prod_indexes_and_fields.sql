ALTER TABLE sessions ADD COLUMN IF NOT EXISTS error_clicks UInt16 AFTER dead_clicks;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS excessive_scrolls UInt16 AFTER quick_backs;
ALTER TABLE sessions ADD INDEX IF NOT EXISTS idx_sessions_user_hash user_id_hash TYPE bloom_filter(0.01) GRANULARITY 4;
ALTER TABLE sessions ADD INDEX IF NOT EXISTS idx_sessions_visitor visitor_id TYPE bloom_filter(0.01) GRANULARITY 4;

ALTER TABLE events ADD COLUMN IF NOT EXISTS event_id UUID;
ALTER TABLE events ADD INDEX IF NOT EXISTS idx_events_session session_id TYPE bloom_filter(0.01) GRANULARITY 4;

ALTER TABLE heatmap_clicks ADD COLUMN IF NOT EXISTS session_id UUID;
ALTER TABLE heatmap_clicks ADD COLUMN IF NOT EXISTS batch_seq UInt32;
ALTER TABLE heatmap_clicks ADD COLUMN IF NOT EXISTS event_id UUID;