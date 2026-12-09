-- Report and model usage (report-usage-statistics). Anonymous counts per UTC day and last-used
-- times; nothing says who used an item.

CREATE TABLE report_usage_days (
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  day date NOT NULL,
  views integer NOT NULL DEFAULT 0,
  runs integer NOT NULL DEFAULT 0,
  PRIMARY KEY (report_id, day)
);
CREATE INDEX report_usage_days_day_idx ON report_usage_days (day);

CREATE TABLE model_usage_days (
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  day date NOT NULL,
  queries integer NOT NULL DEFAULT 0,
  PRIMARY KEY (model_id, day)
);
CREATE INDEX model_usage_days_day_idx ON model_usage_days (day);

CREATE TABLE report_usage (
  report_id uuid PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
  last_viewed_at timestamptz,
  last_run_at timestamptz
);

CREATE TABLE model_usage (
  model_id uuid PRIMARY KEY REFERENCES models(id) ON DELETE CASCADE,
  last_queried_at timestamptz
);

-- One row: when counting began, so the page can say what its counts cover.
CREATE TABLE usage_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  recording_since timestamptz NOT NULL DEFAULT now()
);
INSERT INTO usage_settings DEFAULT VALUES;

-- Runs still stored that were queued (skipped and owner-unavailable turns never had a job).
INSERT INTO report_usage_days (report_id, day, runs)
SELECT report_id, (queued_at AT TIME ZONE 'UTC')::date, count(*)
FROM report_runs
WHERE job_id IS NOT NULL
  AND (queued_at AT TIME ZONE 'UTC')::date >= (now() AT TIME ZONE 'UTC')::date - 400
GROUP BY 1, 2;

INSERT INTO report_usage (report_id, last_run_at)
SELECT report_id, max(queued_at) FROM report_runs WHERE job_id IS NOT NULL GROUP BY 1;
