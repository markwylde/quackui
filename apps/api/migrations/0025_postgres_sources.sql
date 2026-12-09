-- Postgres sources: live databases attached read-only. The connection lives beside the source row,
-- with the password sealed by QUACKUI_SECRET_KEY; `version` is bumped on every save so work started
-- with older details is discarded, and cached results and query batches notice the change.
ALTER TYPE source_location ADD VALUE IF NOT EXISTS 'postgres';

CREATE TABLE postgres_connections (
  source_id uuid PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  host text NOT NULL,
  port integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database text NOT NULL,
  username text NOT NULL,
  ssl_mode text NOT NULL,
  schemas text[] NOT NULL DEFAULT '{}',
  password_sealed text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Names are unique among Postgres sources, ignoring case. The new value can't be used in the
-- transaction that adds it, so the predicate excludes the file locations instead.
CREATE UNIQUE INDEX sources_postgres_name_idx ON sources (lower(relative_path))
  WHERE location <> 'data' AND location <> 'uploads';
