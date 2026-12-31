CREATE INDEX IF NOT EXISTS ix_users_org_id ON users(org_id);
CREATE INDEX IF NOT EXISTS ix_projects_org_id ON projects(org_id);
CREATE INDEX IF NOT EXISTS ix_saved_segments_project_id ON saved_segments(project_id);
CREATE INDEX IF NOT EXISTS ix_deletion_requests_pending
    ON deletion_requests(status, requested_at)
    WHERE status IN ('pending', 'processing');
CREATE INDEX IF NOT EXISTS ix_audit_log_org_at ON audit_log(org_id, at DESC);

ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_projects_sample_rate') THEN
        ALTER TABLE projects ADD CONSTRAINT ck_projects_sample_rate CHECK (sample_rate BETWEEN 0 AND 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_projects_retention_days') THEN
        ALTER TABLE projects ADD CONSTRAINT ck_projects_retention_days CHECK (retention_days BETWEEN 1 AND 365);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_projects_masking_mode') THEN
        ALTER TABLE projects ADD CONSTRAINT ck_projects_masking_mode CHECK (masking_mode IN ('strict', 'inputs', 'off'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_deletion_subject_type') THEN
        ALTER TABLE deletion_requests ADD CONSTRAINT ck_deletion_subject_type
            CHECK (subject_type IN ('user', 'visitor', 'session', 'project'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_deletion_status') THEN
        ALTER TABLE deletion_requests ADD CONSTRAINT ck_deletion_status
            CHECK (status IN ('pending', 'processing', 'completed', 'failed'));
    END IF;
END $$;