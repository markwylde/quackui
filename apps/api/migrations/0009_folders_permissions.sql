-- Groups, folders and grants (add-folders-and-permissions). Forward-only: back up first.

CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name citext NOT NULL UNIQUE,
  -- Everyone: one built-in row with no member rows; access queries treat it as every user.
  builtin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX groups_one_builtin_idx ON groups (builtin) WHERE builtin;
INSERT INTO groups (name, builtin) VALUES ('Everyone', true);

CREATE TABLE group_members (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_members_user_idx ON group_members (user_id);

-- A private tree is marked by root_owner_id, copied from its root to every descendant.
CREATE TABLE folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES folders(id) ON DELETE RESTRICT,
  root_owner_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  name citext NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX folders_parent_idx ON folders (parent_id);
CREATE INDEX folders_owner_idx ON folders (root_owner_id);
-- Sibling names are unique; top-level shared folders are siblings of each other.
CREATE UNIQUE INDEX folders_sibling_name_idx ON folders (parent_id, name) NULLS NOT DISTINCT
  WHERE parent_id IS NOT NULL OR root_owner_id IS NULL;
-- Each user has one My reports root.
CREATE UNIQUE INDEX folders_private_root_idx ON folders (root_owner_id)
  WHERE parent_id IS NULL AND root_owner_id IS NOT NULL;

CREATE TABLE folder_grants (
  folder_id uuid NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('view', 'edit')),
  PRIMARY KEY (folder_id, group_id)
);
CREATE INDEX folder_grants_group_idx ON folder_grants (group_id);

CREATE TABLE model_grants (
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (model_id, group_id)
);
CREATE INDEX model_grants_group_idx ON model_grants (group_id);

-- Upgrade: keep today's access. Shared (Everyone: edit) holds every existing report, and
-- Everyone may use every existing model.
INSERT INTO folders (name) VALUES ('Shared');
INSERT INTO folder_grants (folder_id, group_id, level)
  SELECT f.id, g.id, 'edit' FROM folders f, groups g
  WHERE f.name = 'Shared' AND f.parent_id IS NULL AND f.root_owner_id IS NULL AND g.builtin;
INSERT INTO model_grants (model_id, group_id)
  SELECT m.id, g.id FROM models m, groups g WHERE g.builtin;

INSERT INTO folders (name, root_owner_id) SELECT 'My reports', id FROM users;

ALTER TABLE reports ADD COLUMN folder_id uuid REFERENCES folders(id) ON DELETE RESTRICT;
UPDATE reports SET folder_id = (
  SELECT id FROM folders WHERE name = 'Shared' AND parent_id IS NULL AND root_owner_id IS NULL);
ALTER TABLE reports ALTER COLUMN folder_id SET NOT NULL;
ALTER TABLE reports DROP CONSTRAINT reports_name_key;
-- Per folder and model: a folder may hold reports on models a user can't use, and a conflict
-- with one of those must not reveal it (D4).
CREATE UNIQUE INDEX reports_folder_name_idx ON reports (folder_id, model_id, name);

-- Schedules run as their owner: the last saver, or else the creator.
ALTER TABLE report_schedules ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE SET NULL;
UPDATE report_schedules SET owner_id = coalesce(updated_by, created_by);

-- Runs record who they execute as.
ALTER TABLE report_runs ADD COLUMN run_as uuid REFERENCES users(id) ON DELETE SET NULL;
UPDATE report_runs r SET run_as = coalesce(r.requested_by,
  (SELECT s.owner_id FROM report_schedules s WHERE s.id = r.schedule_id));
