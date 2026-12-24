-- Reference ClickHouse schema matching Brightcone Replay PostgreSQL models.
-- Kept in sync with backend/alembic/versions/0003 through 0007.

CREATE TABLE IF NOT EXISTS replay_events (
    project_id UUID,
    session_id UUID,
    event_id UUID,
    event_type LowCardinality(String),
    event_timestamp DateTime64(3, 'UTC'),
    payload String,
    received_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(event_timestamp)
ORDER BY (project_id, session_id, event_timestamp, event_id);

CREATE TABLE IF NOT EXISTS replay_session_metadata (
    project_id UUID,
    session_id UUID,
    pseudonymous_user_id Nullable(String),
    device_category LowCardinality(String),
    browser_name LowCardinality(String),
    browser_version String,
    os_name LowCardinality(String),
    os_version String
)
ENGINE = ReplacingMergeTree()
ORDER BY (project_id, session_id);
