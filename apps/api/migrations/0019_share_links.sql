-- Share links (expiring-share-links). Only sha256(secret) is stored; revoking deletes the row.
CREATE TABLE share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  secret_hash text NOT NULL UNIQUE, -- sha256(secret) hex
  report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  -- Whose rows and columns viewers get, with Everyone's.
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  -- The link works only while this user could still create it.
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  password_hash text,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The field and operator each answered prompt had, so a changed prompt stops the link.
  prompts jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_viewed_at timestamptz
);
CREATE INDEX share_links_report_idx ON share_links (report_id);
CREATE INDEX share_links_group_idx ON share_links (group_id);
CREATE INDEX share_links_created_by_idx ON share_links (created_by);
CREATE INDEX share_links_expires_idx ON share_links (expires_at);

-- One row. Off until an admin turns it on.
CREATE TABLE share_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO share_settings DEFAULT VALUES;
