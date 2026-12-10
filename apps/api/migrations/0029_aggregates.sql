-- Aggregate tables (pre-aggregated-tables): admin-defined summaries of a model's fact table at a
-- grain, built into immutable DuckDB files under QUACKUI_AGGREGATES_DIR and used by queries only
-- while fresh. Definitions live beside the model, not in its versions.

CREATE TABLE model_aggregates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  label text NOT NULL,
  -- {table, grain[], measures[]}
  definition jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  auto_refresh boolean NOT NULL DEFAULT true,
  hits bigint NOT NULL DEFAULT 0,
  last_used_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX model_aggregates_label_idx ON model_aggregates (model_id, lower(label));

CREATE TABLE aggregate_builds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_id uuid NOT NULL REFERENCES model_aggregates(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (
    status IN ('queued', 'building', 'ready', 'failed', 'superseded', 'discarded')
  ),
  manual boolean NOT NULL DEFAULT false,
  -- Signature of the definition and model parts it was built from, and the state of every
  -- source it read (set when it starts).
  signature text,
  source_state jsonb,
  -- Grain and part columns and their DuckDB types.
  layout jsonb,
  -- File name relative to the aggregate's directory.
  file text,
  rows bigint,
  bytes bigint,
  fact_rows bigint,
  error_code text,
  error text,
  job_id text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ended_at timestamptz
);
-- At most one build waits per aggregate; requests coalesce on it.
CREATE UNIQUE INDEX aggregate_builds_queued_idx ON aggregate_builds (aggregate_id)
  WHERE status = 'queued';
CREATE INDEX aggregate_builds_aggregate_idx ON aggregate_builds (aggregate_id, requested_at DESC);
CREATE INDEX aggregate_builds_ended_idx ON aggregate_builds (status, ended_at);

-- Directories of deleted aggregates (including through a model delete), removed after the grace
-- period so queries and runs already reading them finish.
CREATE TABLE aggregate_trash (
  aggregate_id uuid PRIMARY KEY,
  deleted_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION model_aggregates_trash() RETURNS trigger AS $$
BEGIN
  INSERT INTO aggregate_trash (aggregate_id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER model_aggregates_trash AFTER DELETE ON model_aggregates
  FOR EACH ROW EXECUTE FUNCTION model_aggregates_trash();
