-- Scheduled delivery and alerts (add-scheduled-delivery-and-alerts). Additive; existing schedules
-- have no deliveries, so nothing is sent after the upgrade.

CREATE TABLE delivery_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('email', 'slack', 'webhook')),
  name citext NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true,
  -- Non-secret settings.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Field name to ciphertext (D2).
  secrets jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Bumped by every edit, including disabling.
  revision integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE schedule_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES report_schedules(id) ON DELETE CASCADE,
  -- A destination in use can't be deleted.
  destination_id uuid NOT NULL REFERENCES delivery_destinations(id) ON DELETE RESTRICT,
  position integer NOT NULL,
  recipients jsonb NOT NULL DEFAULT '[]'::jsonb,
  channel text,
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  note text NOT NULL DEFAULT '',
  failure_notices boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1
);
CREATE INDEX schedule_deliveries_schedule_idx ON schedule_deliveries (schedule_id, position);
CREATE INDEX schedule_deliveries_destination_idx ON schedule_deliveries (destination_id);

ALTER TABLE report_schedules
  ADD COLUMN alert jsonb,
  -- What the alert's state belongs to: owner, row access, report revision, alert and answers (D4).
  ADD COLUMN alert_state_key text,
  ADD COLUMN alert_last_known boolean,
  ADD COLUMN alert_blocked boolean NOT NULL DEFAULT false,
  -- Bumped by every save; a run queued under an older value changes no alert state.
  ADD COLUMN config_rev integer NOT NULL DEFAULT 1;

ALTER TABLE report_runs
  ADD COLUMN delivery_plan jsonb,
  ADD COLUMN alert_result jsonb;

-- One row per run and target.
CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'alert', 'alert_notice', 'failure', 'manual')),
  -- The schedule delivery it came from and its revision; null for a manual send. No foreign key:
  -- a removed delivery must still be recognised as removed.
  schedule_delivery_id uuid,
  schedule_delivery_revision integer,
  schedule_name text,
  destination_id uuid REFERENCES delivery_destinations(id) ON DELETE SET NULL,
  destination_revision integer NOT NULL,
  destination_name text NOT NULL,
  destination_type text NOT NULL CHECK (destination_type IN ('email', 'slack', 'webhook')),
  target text,
  content jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  -- Manual sends act as the sender; scheduled ones as the run's run_as.
  sender_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_name text,
  position integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled', 'not_sent')),
  reason text,
  mode text CHECK (mode IN ('data', 'link_only')),
  mode_reason text,
  omitted jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Attempts since it was created or last retried by hand.
  tries integer NOT NULL DEFAULT 0,
  job_id text,
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((trigger = 'manual') = (schedule_delivery_id IS NULL))
);
CREATE INDEX deliveries_run_idx ON deliveries (run_id, created_at, position);
CREATE INDEX deliveries_pending_idx ON deliveries (status) WHERE status = 'pending';
CREATE INDEX deliveries_destination_idx ON deliveries (destination_id);
CREATE INDEX deliveries_schedule_delivery_idx ON deliveries (schedule_delivery_id);

CREATE TABLE delivery_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id uuid NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL DEFAULT 'sending'
    CHECK (outcome IN ('sending', 'delivered', 'retry', 'failed', 'cancelled')),
  error text
);
CREATE INDEX delivery_attempts_delivery_idx ON delivery_attempts (delivery_id, id);
