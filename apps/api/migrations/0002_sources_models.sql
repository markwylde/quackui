CREATE TYPE source_location AS ENUM ('data', 'uploads');
CREATE TYPE source_status AS ENUM ('pending', 'ready', 'missing', 'error');

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location source_location NOT NULL,
  relative_path text NOT NULL,
  name text NOT NULL,
  size_bytes bigint,
  mtime_ms bigint,
  status source_status NOT NULL DEFAULT 'pending',
  error text,
  fingerprint text,
  table_count integer,
  last_scanned_at timestamptz,
  introspected_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location, relative_path)
);
CREATE INDEX sources_status_idx ON sources (status);

CREATE TABLE source_catalogs (
  source_id uuid PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  catalog jsonb NOT NULL,
  stats jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name citext NOT NULL UNIQUE,
  description text,
  current_version integer NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE model_versions (
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  version integer NOT NULL,
  definition jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (model_id, version)
);

CREATE TABLE model_version_sources (
  model_id uuid NOT NULL,
  version integer NOT NULL,
  alias text NOT NULL,
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  fingerprint text NOT NULL,
  PRIMARY KEY (model_id, version, alias),
  UNIQUE (model_id, version, source_id),
  FOREIGN KEY (model_id, version) REFERENCES model_versions(model_id, version) ON DELETE CASCADE
);
CREATE INDEX model_version_sources_source_idx ON model_version_sources (source_id);
