-- Minimal additive migration: stores project industry for dashboard display
ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS industry text;
