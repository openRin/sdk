export interface BundledMigration {
  name: string;
  sql: string;
  pluginId?: string;
  ownedTables?: readonly string[];
}

const KERNEL_SQL = `-- Kernel D1 / SQLite schema (auth, settings, and plugin storage)

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  avatar_url TEXT,
  password_hash TEXT,
  role TEXT DEFAULT 'member' NOT NULL,
  status TEXT DEFAULT 'active' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (username);
CREATE INDEX IF NOT EXISTS users_role_status_idx ON users (role, status);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  access_token_enc TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS oauth_provider_uid_unique ON oauth_accounts (provider, provider_user_id);
CREATE INDEX IF NOT EXISTS oauth_user_id_idx ON oauth_accounts (user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  refresh_token_hash TEXT,
  mode TEXT DEFAULT 'cookie' NOT NULL,
  user_agent TEXT DEFAULT '' NOT NULL,
  ip_address TEXT DEFAULT '' NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_hash_unique ON sessions (token_hash);
CREATE INDEX IF NOT EXISTS sessions_refresh_hash_idx ON sessions (refresh_token_hash);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  prefix TEXT NOT NULL,
  scopes_json TEXT DEFAULT '["*"]' NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS api_tokens_hash_unique ON api_tokens (token_hash);
CREATE INDEX IF NOT EXISTS api_tokens_user_id_idx ON api_tokens (user_id);

CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  is_public INTEGER DEFAULT 0 NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (plugin_id, key)
);

CREATE TABLE IF NOT EXISTS plugin_tables (
  plugin_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (plugin_id, table_name)
);
`;

const SITE_ASSETS_SQL = `CREATE TABLE IF NOT EXISTS site_assets (
  key TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
`;

const PERF_INDEXES_SQL = `-- Performance indexes for hot-path reads, session cleanup, and uniqueness invariants
CREATE INDEX IF NOT EXISTS site_settings_public_idx ON site_settings (key, value_json) WHERE is_public = 1;
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_tables_table_name_unique ON plugin_tables (table_name);
DROP INDEX IF EXISTS oauth_user_id_idx;
CREATE UNIQUE INDEX IF NOT EXISTS oauth_user_provider_unique ON oauth_accounts (user_id, provider);
`;

const BACKGROUND_JOBS_SQL = `-- Unified background job & debounced task ledger
CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  plugin_id TEXT NOT NULL DEFAULT 'core',
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  phase TEXT NOT NULL DEFAULT '',
  permission TEXT NOT NULL DEFAULT 'site:manage',
  created_by INTEGER,
  dedupe_key TEXT,
  generation INTEGER NOT NULL DEFAULT 1,
  total INTEGER NOT NULL DEFAULT 1,
  completed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  retryable INTEGER NOT NULL DEFAULT 0,
  retry_payload_json TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  errors_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT,
  cache_scope TEXT,
  run_after TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS background_jobs_status_updated_idx ON background_jobs (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS background_jobs_status_run_after_idx ON background_jobs (status, run_after);
CREATE INDEX IF NOT EXISTS background_jobs_permission_updated_idx ON background_jobs (permission, updated_at DESC);
CREATE INDEX IF NOT EXISTS background_jobs_created_at_idx ON background_jobs (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS background_jobs_active_dedupe_idx ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('scheduled', 'queued', 'running');
`;

const PAGE_INPUT_DEPS_SQL = `-- Reverse dependency index for automatic static-page input provenance
CREATE TABLE IF NOT EXISTS page_input_deps (
  tag TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (tag, path)
);
CREATE INDEX IF NOT EXISTS idx_page_input_deps_path ON page_input_deps (path);
`;

const TRIM_BACKGROUND_JOBS_INDEXES_SQL = `-- Trim redundant non-unique indexes on background_jobs (table is pruned to <=200 rows).
-- Keeps PRIMARY KEY (id), background_jobs_status_updated_idx, and background_jobs_active_dedupe_idx
-- to reduce index count from 6 to 3 (D1 write amplification from 7x to 4x per row write).
DROP INDEX IF EXISTS background_jobs_status_run_after_idx;
DROP INDEX IF EXISTS background_jobs_permission_updated_idx;
DROP INDEX IF EXISTS background_jobs_created_at_idx;
`;

const BACKGROUND_JOBS_STATUS_CREATED_IDX_SQL = `-- Support zero-write LIMIT 1 / OFFSET pruning pre-checks on terminal background_jobs rows.
CREATE INDEX IF NOT EXISTS background_jobs_status_created_idx ON background_jobs (status, created_at);
`;

export const KERNEL_MIGRATIONS: readonly BundledMigration[] = [
  {
    name: "0000_kernel.sql",
    sql: KERNEL_SQL,
  },
  {
    name: "0001_site_assets.sql",
    sql: SITE_ASSETS_SQL,
  },
  {
    name: "0002_perf_indexes.sql",
    sql: PERF_INDEXES_SQL,
  },
  {
    name: "0003_background_jobs.sql",
    sql: BACKGROUND_JOBS_SQL,
  },
  {
    name: "0004_page_input_deps.sql",
    sql: PAGE_INPUT_DEPS_SQL,
  },
  {
    name: "0005_trim_background_jobs_indexes.sql",
    sql: TRIM_BACKGROUND_JOBS_INDEXES_SQL,
  },
  {
    name: "0006_background_jobs_status_created_idx.sql",
    sql: BACKGROUND_JOBS_STATUS_CREATED_IDX_SQL,
  },
];

export const BUNDLED_MIGRATIONS: readonly BundledMigration[] = KERNEL_MIGRATIONS;
