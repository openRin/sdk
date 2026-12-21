-- Unified background job & debounced task ledger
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
