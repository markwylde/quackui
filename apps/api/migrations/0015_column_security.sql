-- Column-level security (add-column-level-security). Forward-only: back up first.
-- Rolling the application back would expose protected data: stop the API, remove model use
-- grants of restricted groups and delete run history of affected models before any rollback.

-- Bumped by every change to the source's protections and grants. 0: never protected.
ALTER TABLE sources ADD COLUMN column_policy_revision integer NOT NULL DEFAULT 0;

-- A protected column, in every model over the source. Users without a grant can't use it.
CREATE TABLE column_protections (
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  column_name text NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, schema_name, table_name, column_name)
);

CREATE TABLE column_grants (
  source_id uuid NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  column_name text NOT NULL,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('full', 'masked')),
  PRIMARY KEY (source_id, schema_name, table_name, column_name, group_id),
  FOREIGN KEY (source_id, schema_name, table_name, column_name)
    REFERENCES column_protections ON DELETE CASCADE
);
CREATE INDEX column_grants_group_idx ON column_grants (group_id);
