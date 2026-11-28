-- Row-level security (add-row-level-security). Forward-only: back up first.
-- Rolling the application back would expose secured data: remove model use grants for
-- restricted groups before any rollback.

-- Per-model settings, outside model versions so they apply to every version (D1). A model
-- without a row here has security off and policy revision 0 (never changed).
CREATE TABLE model_row_security (
  model_id uuid PRIMARY KEY REFERENCES models(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  -- refKeys of non-fact tables marked open reference data (D5).
  open_tables jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Bumped by every change to settings, rules or open tables, and by confirmed rebinds (D7, D9).
  policy_revision integer NOT NULL DEFAULT 0,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One rule per (model, group): unrestricted, or allow-list conditions bound to the table,
-- column and kind of their dimension when saved (D9).
CREATE TABLE model_row_rules (
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  unrestricted boolean NOT NULL DEFAULT false,
  conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (model_id, group_id),
  CHECK (unrestricted = (conditions #>> '{}' = '[]'))
);
CREATE INDEX model_row_rules_group_idx ON model_row_rules (group_id);

-- Acknowledged overlaps between a secured model and another model, per shared table (D11).
CREATE TABLE model_overlap_acks (
  secured_model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  other_model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  by_user uuid REFERENCES users(id) ON DELETE SET NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (secured_model_id, other_model_id, source_id, schema_name, table_name)
);
CREATE INDEX model_overlap_acks_other_idx ON model_overlap_acks (other_model_id);

-- The access key of the user a run executed as, recorded when execution starts (D7).
ALTER TABLE report_runs ADD COLUMN access_key text;
