-- Report runs (manual and scheduled) with their queries, results and logs.
CREATE TABLE report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  name citext NOT NULL,
  cron text NOT NULL,
  timezone text NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, name)
);

CREATE TABLE report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  report_name text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  schedule_id uuid REFERENCES report_schedules(id) ON DELETE SET NULL,
  schedule_name text,
  scheduled_for timestamptz,
  trigger_job_id text UNIQUE,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'skipped')),
  error_code text,
  error text,
  cancel_requested_at timestamptz,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  definition jsonb NOT NULL,
  labels jsonb,
  report_revision integer NOT NULL,
  model_id uuid NOT NULL,
  model_version integer,
  job_id text,
  stored_bytes bigint NOT NULL DEFAULT 0,
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer
);
CREATE INDEX report_runs_report_idx ON report_runs (report_id, queued_at DESC, id DESC);
CREATE INDEX report_runs_queued_idx ON report_runs (queued_at DESC, id DESC);
CREATE INDEX report_runs_active_idx ON report_runs (status) WHERE status IN ('queued', 'running');
CREATE UNIQUE INDEX report_runs_schedule_active_idx ON report_runs (schedule_id)
  WHERE status IN ('queued', 'running') AND schedule_id IS NOT NULL;

CREATE TABLE run_queries (
  run_id uuid NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  block_id text NOT NULL,
  part text NOT NULL CHECK (part IN ('main', 'rowTotals', 'colTotals', 'grand')),
  status text NOT NULL CHECK (status IN ('running', 'ok', 'error', 'cancelled')),
  sql text,
  params jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer,
  row_count integer,
  truncated boolean,
  result jsonb,
  result_omitted boolean NOT NULL DEFAULT false,
  error_code text,
  error text,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE run_logs (
  run_id uuid NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  at timestamptz NOT NULL DEFAULT now(),
  level text NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  message text NOT NULL,
  block_id text,
  PRIMARY KEY (run_id, seq)
);
