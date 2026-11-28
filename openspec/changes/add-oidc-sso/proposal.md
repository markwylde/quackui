# Proposal

## Why

QuackUI supports only local passwords, so organisations must create accounts by hand and cannot apply their identity provider's sign-in policies.

## What Changes

- Sign in through one **OpenID Connect** provider configured by environment variables, using the authorization code flow with PKCE.
- Create accounts on first sign-in with role **viewer**, optionally limited to allowed email domains.
- Link to an existing non-admin account by **verified** email, then recognise it by the provider's subject. Existing admin accounts are never linked by email: the signed-in admin links SSO from their Account page.
- Record each account's last provider-verified email.
- Map provider group claims to QuackUI groups, updated at each sign-in.
- Keep password sign-in, with an option to allow it **for admins only**.
- Limit the age of SSO sessions so access removed at the provider takes effect.

## Apply order

The nine feature changes are applied in this order, and each depends on all earlier ones: 1 `add-folders-and-permissions`, 2 `add-row-level-security`, 3 `add-oidc-sso`, 4 `export-report-data`, 5 `add-scheduled-delivery-and-alerts`, 6 `add-relative-date-filters`, 7 `add-calculated-fields`, 8 `add-conditional-formatting`, 9 `add-report-tabs-and-content`. A later change owns its integration with earlier ones.

This change is number 3. Group mapping uses the groups of change 1, and membership changes feed the row filters of change 2.

## Capabilities

### New Capabilities

- `single-sign-on`: configuration, sign-in flow, provisioning, linking, group mapping and SSO sessions.

### Modified Capabilities

- `user-auth`: password sign-in can be limited, some accounts have no password, and the SSO endpoints are public.

## Impact

- New Postgres migration (next free number): nullable password hash, external identities, pending sign-ins, session sign-in method.
- `apps/api`: configuration, OIDC start, callback and account-link routes and a public sign-in options route; new dependency `openid-client`.
- `apps/web`: login page button and errors, Account and Users screens, managed-group markers.
- Deployment: OIDC needs `QUACKUI_PUBLIC_URL` and outbound access from the API container to the provider. New variables in `.env.example`, compose files and README.
