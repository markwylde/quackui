-- Single sign-on through one OpenID Connect provider (add-oidc-sso).

-- Accounts created by SSO have no password.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- A provider identity bound to an account. Links at another issuer are ignored, not deleted.
CREATE TABLE user_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The email the provider last marked verified, kept apart from users.email.
  verified_email citext,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at timestamptz,
  PRIMARY KEY (issuer, subject),
  UNIQUE (user_id, issuer)
);

-- Pending sign-ins and links, keyed by sha256(state). Single use; rows expire after 10 minutes.
CREATE TABLE oidc_flows (
  state_hash text PRIMARY KEY,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  return_to text NOT NULL,
  -- Set for a link flow: the account and session that started it.
  link_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  link_session_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX oidc_flows_expires_idx ON oidc_flows (expires_at);

-- How each session signed in. Existing sessions used a password.
ALTER TABLE sessions
  ADD COLUMN auth_method text NOT NULL DEFAULT 'password'
    CHECK (auth_method IN ('password', 'sso')),
  ADD COLUMN oidc_issuer text,
  ADD CONSTRAINT sessions_sso_issuer_chk CHECK ((auth_method = 'sso') = (oidc_issuer IS NOT NULL));

-- Memberships SSO controls, by group id so renames don't lose track.
ALTER TABLE group_members ADD COLUMN sso_managed boolean NOT NULL DEFAULT false;
