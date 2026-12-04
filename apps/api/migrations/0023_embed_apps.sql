-- Embedding apps (embed-reports): hosts that frame reports for their own users with signed tokens.
-- The signing secret is sealed with QUACKUI_SECRET_KEY; secret_version changes on every rotation.
CREATE TABLE embed_apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name citext NOT NULL UNIQUE,
  -- Canonical origins (scheme://host[:port]) allowed to frame /embed/<id>.
  origins jsonb NOT NULL,
  secret_sealed text NOT NULL,
  secret_version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX embed_apps_created_by_idx ON embed_apps (created_by);

-- The groups an app's tokens may name; deleting a group removes it from every app.
CREATE TABLE embed_app_groups (
  app_id uuid NOT NULL REFERENCES embed_apps(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (app_id, group_id)
);
CREATE INDEX embed_app_groups_group_idx ON embed_app_groups (group_id);
