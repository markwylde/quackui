-- Relative date periods: the zone and instant a run resolved periods from, and the dates.
-- Nullable: older runs show no period dates.
ALTER TABLE report_runs
  ADD COLUMN period_zone text,
  ADD COLUMN as_of timestamptz,
  ADD COLUMN resolved_periods jsonb;
