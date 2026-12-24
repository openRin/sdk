-- Support zero-write LIMIT 1 / OFFSET pruning pre-checks on terminal background_jobs rows.
CREATE INDEX IF NOT EXISTS background_jobs_status_created_idx ON background_jobs (status, created_at);
