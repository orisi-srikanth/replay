-- Required for case-insensitive email (citext)
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS orgs (
    id bigserial PRIMARY KEY,
    name text NOT NULL,
    created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
    id bigserial PRIMARY KEY,
    org_id bigint REFERENCES orgs,
    email citext UNIQUE,
    role text CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
    sso_subject text
);

CREATE TABLE IF NOT EXISTS projects (
    id serial PRIMARY KEY,
    org_id bigint REFERENCES orgs,
    name text,
    project_key text UNIQUE,
    allowed_origins text[],
    sample_rate smallint DEFAULT 100,
    masking_mode text DEFAULT 'strict',
    mask_selectors text[],
    block_selectors text[],
    phi boolean DEFAULT true,
    require_consent boolean DEFAULT false,
    retention_days smallint DEFAULT 30,
    identify_secret bytea,
    enabled boolean DEFAULT true,
    updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saved_segments (
    id bigserial PRIMARY KEY,
    project_id int REFERENCES projects,
    name text,
    filter jsonb,
    created_by bigint REFERENCES users
);

CREATE TABLE IF NOT EXISTS deletion_requests (
    id bigserial PRIMARY KEY,
    project_id int REFERENCES projects,
    subject_type text,
    subject_id text,
    status text,
    requested_at timestamptz DEFAULT now(),
    completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS audit_log (
    id bigserial PRIMARY KEY,
    org_id bigint REFERENCES orgs,
    actor_id bigint REFERENCES users,
    action text,
    target text,
    meta jsonb,
    at timestamptz DEFAULT now()
); 
    