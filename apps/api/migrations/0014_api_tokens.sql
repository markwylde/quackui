-- API tokens (add-api-tokens). Only sha256(token) is stored; revoking deletes the row.
CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE, -- sha256(token) hex
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The owner's auth_epoch: a reset or disable ends the token even if its row survives.
  auth_epoch integer NOT NULL,
  name text NOT NULL,
  -- NULL: every endpoint that accepts tokens.
  scopes text[] CHECK (scopes IS NULL OR cardinality(scopes) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);
CREATE INDEX api_tokens_expires_idx ON api_tokens (expires_at);
