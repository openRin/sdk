-- Reverse dependency index for automatic static-page input provenance
CREATE TABLE IF NOT EXISTS page_input_deps (
  tag TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (tag, path)
);
CREATE INDEX IF NOT EXISTS idx_page_input_deps_path ON page_input_deps (path);
