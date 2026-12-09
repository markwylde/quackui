-- Query executions for File › Queries (admin-slow-queries). One row per query that waited for or
-- held a query slot; nothing says who ran it. Rows end 30 days before they are deleted.

CREATE TABLE query_log (
  id uuid PRIMARY KEY,
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  report_id uuid REFERENCES reports(id) ON DELETE SET NULL,
  -- No foreign key: runs are purged on their own schedule.
  run_id uuid,
  origin text NOT NULL CHECK (origin IN ('app', 'api', 'run', 'export', 'share', 'embed')),
  status text NOT NULL CHECK (status IN
    ('waiting', 'running', 'ok', 'failed', 'timeout', 'cancelled', 'admin_cancelled', 'lost')),
  queued_at timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  wait_ms integer,
  duration_ms integer,
  row_count integer,
  error_code text,
  error text,
  sql text NOT NULL,
  cancel_requested_at timestamptz
);
CREATE INDEX query_log_ended_idx ON query_log (ended_at);
CREATE INDEX query_log_active_idx ON query_log (queued_at) WHERE ended_at IS NULL;
CREATE INDEX query_log_report_idx ON query_log (report_id, ended_at);
CREATE INDEX query_log_model_idx ON query_log (model_id, ended_at);
