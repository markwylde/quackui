-- Forgotten-password email (forgotten-password-email). Off until an admin chooses a destination.

-- The one email destination that sends account email, if any. Its own table, so moving the choice
-- locks no destination a schedule is being saved with.
CREATE TABLE account_email_destination (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  destination_id uuid NOT NULL REFERENCES delivery_destinations(id) ON DELETE CASCADE
);

CREATE TABLE password_resets (
  id text PRIMARY KEY, -- sha256(token) hex
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- As of the request: any later password change, reset or disable ends the link.
  auth_epoch integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id);
CREATE INDEX password_resets_expires_idx ON password_resets (expires_at);
