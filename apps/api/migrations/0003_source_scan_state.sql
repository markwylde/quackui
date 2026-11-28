-- One row describing scan activity across all API instances, so the UI can tell a requested or
-- queued scan from an idle system.
CREATE TABLE source_scan_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  requested_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  -- start time of the most recent run that finished: requests after it are still outstanding
  last_run_started_at timestamptz
);
INSERT INTO source_scan_state DEFAULT VALUES;
