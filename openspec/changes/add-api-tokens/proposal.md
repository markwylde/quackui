# Proposal

## Why

Scripts have no scoped, revocable way to call the API: the only credential is a browser session, which needs a password or SSO and an `Origin` header (issue #53).

## What Changes

- Users create named API tokens from File › Account, always with an expiry (1 to 365 days; the form starts at 90), and revoke them there. The token is shown once; only its hash is stored.
- Requests may authenticate with `Authorization: Bearer quackui_pat_…`. Such a request acts with the owner's access at that moment and ignores any cookie, so the CSRF origin check does not apply to it.
- A token can be limited to scopes (`reports:read`, `reports:write`, `data:read`, `runs:read`, `runs:write`, `models:read`, `models:write`, `admin:read`, `admin:write`). A write scope includes its read scope. Without scopes it can do whatever its owner can through token-enabled endpoints.
- Endpoints that manage credentials (tokens, passwords, SSO linking, creating and changing users, sign-out) never accept a token, so a leaked token cannot outlive its revocation. An endpoint accepts tokens only if it names a scope.
- Admins see and revoke any user's tokens in File › Users. Disabling a user or resetting their password revokes their tokens.

## Capabilities

### New Capabilities
- `api-tokens`: creating, scoping, expiring, revoking and authenticating with API tokens.

### Modified Capabilities
- `user-auth`: endpoints accept a token as well as a session; the origin check is for cookie-authenticated requests; disabling a user or resetting a password revokes tokens.
- `app-shell`: Account and Users show tokens.
- `browser-commands`: commands to list and revoke tokens (not to create them).

## Impact

- New migration `0014_api_tokens.sql`; `apps/api/src/auth/tokens.ts` and routes; `handler()` in `apps/api/src/http.ts`; a scope table for the existing routes.
- `packages/shared` (token schemas), `apps/web` Account and Users pages, browser commands, README.
