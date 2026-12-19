-- Performance indexes for hot-path reads, session cleanup, and uniqueness invariants
CREATE INDEX IF NOT EXISTS site_settings_public_idx ON site_settings (key, value_json) WHERE is_public = 1;
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_tables_table_name_unique ON plugin_tables (table_name);
DROP INDEX IF EXISTS oauth_user_id_idx;
CREATE UNIQUE INDEX IF NOT EXISTS oauth_user_provider_unique ON oauth_accounts (user_id, provider);
