-- Query results keyed by a hash of the model version, normalised spec, effective limit and the
-- identity, fingerprint, size and mtime of every source file (see the query-engine design).
CREATE TABLE query_cache (
  key text PRIMARY KEY,
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  model_version int NOT NULL,
  result jsonb NOT NULL,
  bytes int NOT NULL,
  hits int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX query_cache_expires ON query_cache (expires_at);
CREATE INDEX query_cache_model ON query_cache (model_id);
CREATE INDEX query_cache_created ON query_cache (created_at);
