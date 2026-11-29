# Design

## Context

Every route goes through `handler()`, which checks the origin, resolves a cookie session, checks the role, then validates the body. Handlers use `ctx.user` as the actor, so access rules (folders, grants, row security) need no changes. Sessions are sha256-hashed random 256-bit values. A concurrent change (#60) adds a forced password change for password sessions.

## Goals / Non-Goals

**Goals:** one authentication path in `handler()`, fail-closed for routes added later.

**Non-Goals:** service accounts without a user, per-item scopes (one report or model), token rate limits, OAuth, an audit log, and published API documentation beyond the README.

## Decisions

- **Token format `quackui_pat_` + 43 base64url characters (256 random bits), stored as sha256 hex.** High entropy needs no slow hash and allows an index lookup. No part of the secret is kept for display: the name identifies it. The prefix lets secret scanners find leaks.
- **Only `Bearer quackui_pat_…` is treated as a token.** Reverse proxies that authenticate (oauth2-proxy, basic auth) forward their own `Authorization` header on browser requests; those must keep using the cookie. Once the prefix matches, the cookie is never consulted and a bad token is 401.
- **Origin check moves behind the credential choice.** It is skipped only when a token is presented to a route that can accept one. Browsers never attach a custom `Authorization` header cross-site without a CORS preflight, which the API does not answer. Public routes ignore tokens and keep the check.
- **One table of method and path to scope (`auth/token-scopes.ts`), applied to the routes at startup; a route missing from it is session only.** New routes are closed to tokens until someone chooses, an entry for a route that does not exist stops startup, and the token surface can be audited in one file. `"any"` marks `GET /api/auth/me`, where a script checks its token. A test fixes which routes are session only, so a new one is a visible choice. Alternatives rejected: an option on each handler call (scatters the table over every route file), and deriving scopes from the method (POST is often a read here, and it fails open).
- **A write scope includes its read scope; nothing else is implied.** Many writes return what they change (cancelling a run returns its SQL and log, duplicating a report returns its definition), so exact write scopes would leak reads or need two scopes per route. The scope is checked as well as the role, so `admin:*` on a viewer's token gives nothing. Scopes are chosen regardless of the owner's present role, because the role can change.
- **Scope map.** `reports`: reports, folders, images. `data:read`: queries, SQL preview, report export. `runs:read`: runs, results, run export, schedules, schedule preview, deliveries. `runs:write`: start, cancel, schedules, send and retry deliveries. `models`: models, drafts, versions, sources. `admin`: groups, folder and model grants, row security, destinations, private-folder list, user list (read only). `GET /api/destinations` takes `runs:read` (editors schedule with it) or `admin:read`; its admin view (settings, not just names) also needs `admin:read`. Row-security decisions inside a model save (`confirmRowRules`, `acknowledgeOverlap`) need `admin:write` too.
- **Session only:** token endpoints, password change, SSO link, sign-out, and creating, changing or resetting users. Any of these could mint a credential that survives revocation.
- **Tokens carry the owner's `auth_epoch`.** Creation locks the user row and re-checks the live session (as password change does); disable/reset bump the epoch and delete the tokens in the same transaction, so a creation racing either one fails or is deleted. The epoch check also covers a rollback: an older API that resets a password or disables a user bumps the epoch without knowing about tokens, and they stay dead after re-upgrading. A user changing their own password moves their tokens to the new epoch: rotation should not break scripts, and revoking is on the same page.
- **No creation while the session must change its password.** Otherwise the default bootstrap password could mint a token that survives its replacement. #60 blocks such sessions from every other endpoint too; this check stands alone until then. It uses the session's `mustChangePassword`, so SSO sessions are exempt once #60 scopes that flag to password sessions.
- **Creation is not a browser command.** Any script in the page can call the command facade, and its design omits credentials from returned data. Listing and revoking are commands; a revoke command acts at once, like other destructive commands.
- **Token lookup joins the live user** (not disabled, not expired); role and groups are read per request. The password sign-in and SSO session policies do not apply to tokens. A token request is never subject to a pending password change: an admin reset already deletes the tokens, and the owner can't create one before changing.
- **Revoking deletes the row.** Expired rows stay listed for 30 days, then the hourly `auth.cleanup` job removes them. At most 50 unexpired tokens per user, counted under the user lock.
- **`last_used_at` is written at most every 5 minutes**, like sessions.
- **`SessionUser.sessionId` becomes nullable**: null for a token. Routes that use it check for it.

## Risks / Trade-offs

- [Someone removed at the identity provider keeps a token until it expires] → expiry is mandatory, admins can revoke, disabling ends it at once; the README says so.
- [An unscoped admin token is powerful] → it still cannot touch credentials; the UI suggests choosing scopes.
- [What a token created outlives it: runs, reports, schedules and their deliveries] → they belong to the owner and are re-checked against the owner's access, as if made in the UI. Specified, and said in the README, so revoking after a leak includes checking schedules.
- [Scope missing on a route] → fails closed with 403; the route test lists it.

## Migration Plan

Additive table; rolling back leaves it unused, and the epoch keeps tokens ended by an older version dead.
