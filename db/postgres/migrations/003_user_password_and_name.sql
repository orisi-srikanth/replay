-- Minimal additive migration: enables email/password login alongside SSO (no extra tables)
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS full_name text,
    ADD COLUMN IF NOT EXISTS password_hash text;
