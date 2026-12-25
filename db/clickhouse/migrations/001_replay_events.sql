-- One row per session, updated as the session progresses; latest version wins
CREATE TABLE IF NOT EXISTS sessions (
    project_id      UInt32,
    date            Date,
    session_id      UUID,
    visitor_id      UUID,
    user_id_hash    String,
    started_at      DateTime64(3),
    ended_at        DateTime64(3),
    duration_ms     UInt32,
    active_ms       UInt32,
    page_count      UInt16,
    click_count     UInt32,
    entry_url       String,
    exit_url        String,
    referrer_domain LowCardinality(String),
    utm_source      LowCardinality(String),
    country         LowCardinality(FixedString(2)),
    device_type     LowCardinality(String),   -- desktop | tablet | mobile
    browser         LowCardinality(String),
    os              LowCardinality(String),
    viewport_w      UInt16,
    rage_clicks     UInt16,
    dead_clicks     UInt16,
    error_count     UInt16,
    quick_backs     UInt16,
    frustration     Float32,
    tags            Map(LowCardinality(String), String),
    custom_events   Array(LowCardinality(String)),
    is_closed       UInt8,
    chunk_count     UInt32,
    bytes           UInt64,
    version         UInt64
) ENGINE = ReplacingMergeTree(version)
PARTITION BY toYYYYMM(date)
ORDER BY (project_id, date, session_id)
TTL date + INTERVAL 365 DAY;

-- Semantic events: clicks, page views, errors, custom events, insights
CREATE TABLE IF NOT EXISTS events (
    project_id   UInt32,
    date         Date,
    ts           DateTime64(3),
    session_id   UUID,
    page_seq     UInt16,
    event_type   LowCardinality(String),  -- page_view|click|rage_click|dead_click|error|custom|scroll_depth|vital
    url_path     String,
    url_host     LowCardinality(String),
    device_type  LowCardinality(String),  -- copied from session at extraction time
    selector     String,
    element_text String,
    x            Int16,
    y            Int16,
    value        Float64,
    props        Map(LowCardinality(String), String),
    batch_seq    UInt32
) ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(date)
ORDER BY (project_id, date, event_type, session_id, ts, batch_seq)
TTL date + INTERVAL 365 DAY;

-- Heatmap input: one row per click/tap, with element-relative position
CREATE TABLE IF NOT EXISTS heatmap_clicks (
    project_id   UInt32,
    date         Date,
    url_path     String,
    device_type  LowCardinality(String),
    selector     String,
    rel_x        Float32,   -- 0..1 inside element
    rel_y        Float32,
    page_x       UInt16,
    page_y       UInt32,
    viewport_w   UInt16
) ENGINE = MergeTree
PARTITION BY toYYYYMM(date)
ORDER BY (project_id, url_path, device_type, date)
TTL date + INTERVAL 90 DAY;

-- Pre-aggregated daily rollups for fast dashboards
CREATE MATERIALIZED VIEW IF NOT EXISTS daily_page_stats_mv
ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(date)
ORDER BY (project_id, date, url_path, device_type)
AS SELECT
    project_id,
    date,
    url_path,
    device_type,
    countIfState(event_type = 'page_view')         AS views,
    uniqState(session_id)                          AS sessions,
    countIfState(event_type = 'rage_click')        AS rage,
    countIfState(event_type = 'dead_click')        AS dead,
    avgIfState(value, event_type = 'scroll_depth') AS avg_scroll
FROM events
GROUP BY project_id, date, url_path, device_type;