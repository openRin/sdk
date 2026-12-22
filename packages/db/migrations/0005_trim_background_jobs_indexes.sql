-- Trim redundant non-unique indexes on background_jobs (table is pruned to <=200 rows).
-- Keeps PRIMARY KEY (id), background_jobs_status_updated_idx, and background_jobs_active_dedupe_idx
-- to reduce index count from 6 to 3 (D1 write amplification from 7x to 4x per row write).
DROP INDEX IF EXISTS background_jobs_status_run_after_idx;
DROP INDEX IF EXISTS background_jobs_permission_updated_idx;
DROP INDEX IF EXISTS background_jobs_created_at_idx;
