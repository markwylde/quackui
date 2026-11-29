-- User attributes for row rules (add-row-security-attributes). Forward-only: back up first.
-- An older version refuses queries of users with attribute rules; replace those rules first.

CREATE TABLE user_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name citext NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('text', 'number', 'date', 'boolean')),
  -- The single sign-on claim that sets the values. Null: admins set them.
  claim text,
  -- Moved by every change of the claim, so a sign-in that read claims earlier can't overwrite it.
  claim_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A user's values of an attribute: a canonical list that fits its kind. No row: none.
CREATE TABLE user_attribute_values (
  attribute_id uuid NOT NULL REFERENCES user_attributes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vals jsonb NOT NULL CHECK (jsonb_typeof(vals) = 'array' AND jsonb_array_length(vals) > 0),
  -- The provider configuration a claim's values came from; both null for manual values.
  issuer text,
  client_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attribute_id, user_id),
  CHECK ((issuer IS NULL) = (client_id IS NULL))
);
CREATE INDEX user_attribute_values_user_idx ON user_attribute_values (user_id);

-- When this identity's claim values last changed or were revoked (superseded callbacks).
ALTER TABLE user_identities ADD COLUMN attributes_synced_at timestamptz;
