-- Audit log (add-audit-log). Additive; nothing is reconstructed for earlier activity.

-- No foreign keys: entries outlive the users and records they name.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- clock_timestamp, so the entries of one transaction keep their order.
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'system', 'anonymous')),
  actor_id uuid,
  actor_name text,
  actor_email text,
  action text NOT NULL,
  outcome text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'failure')),
  target_type text,
  target_id text,
  target_name text,
  ip text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC, id DESC);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_id, at DESC, id DESC);

-- One row. Null keeps entries forever.
CREATE TABLE audit_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  retention_days integer CHECK (retention_days BETWEEN 30 AND 3650)
);
INSERT INTO audit_settings (retention_days) VALUES (365);
