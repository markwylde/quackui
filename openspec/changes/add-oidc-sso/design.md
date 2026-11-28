# Design

## Context

Auth is in `apps/api/src/auth`: server sessions checked against `users.auth_epoch`, `password_hash NOT NULL`, and `handler()` access levels `public`, `optional` or a role. The web server proxies `/api/*` on the public origin. The CSRF check covers mutating methods only, so the GET callback relies on OIDC state.

## Goals / Non-Goals

**Goals:**
- Standards-based sign-in that reuses the existing session model.
- Keep an admin password route for when the provider is unavailable.

**Non-Goals:**
- SAML, multiple providers, SCIM or background deprovisioning.
- Role mapping from claims, creating groups from claims, provider (single) logout.
- Storing or using provider access or refresh tokens.
- An unlink or relink screen.

## Decisions

**D1. Settings.** `QUACKUI_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_SCOPES` (default `openid email profile`), `_LABEL` (default "Sign in with SSO"), `_ALLOWED_DOMAINS` (comma list), `_GROUPS_CLAIM` (default `groups`), `_GROUP_MAP` (JSON object from claim value to a group name or list), `_SESSION_MAX_HOURS` (default 24), and `QUACKUI_PASSWORD_LOGIN=all|admins` (default `all`). Environment configuration matches the rest of QuackUI and keeps the secret out of the database. The issuer and the discovered authorization, token, UserInfo and key-set endpoints must all use HTTPS, except on loopback or the test network when explicitly allowed by test configuration; check the discovery document before using it. The redirect URI is `<PUBLIC_URL>/api/auth/oidc/callback`, never derived from forwarded headers.

**D2. `openid-client`** handles discovery, PKCE, token exchange and ID token validation with key rotation. Hand-written token validation was rejected as security-sensitive. Discovery is lazy, cached and retried after failure. Claims come from the ID token, with UserInfo used, after matching its subject, for what it lacks. `email` and `email_verified` are one pair: use the ID token only if it has both, otherwise take both from UserInfo, and never mix them. Name and group claims fall back individually. Compatibility of the library with Bun is confirmed by task 1.3.

**D3. Pending sign-ins in Postgres** (`oidc_flows`: hashed state, nonce, PKCE verifier, return path, expiry). The state is also set in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` on HTTPS). The callback requires both and deletes the row atomically before exchanging the code. Such cookies accompany a top-level GET redirect, so only query response mode is supported. Expired rows join session cleanup. The start and link routes share a limit of 30 starts per IP per 15 minutes, counted in Postgres, which bounds unauthenticated growth of `oidc_flows`. A link flow also stores the user id and session id that started it. On any successful callback the session named by the incoming cookie is deleted before the new one is set.

**D4. Identities** (`user_identities(issuer, subject, user_id)`, unique on `(issuer, subject)` and `(user_id, issuer)`). Matching, linking, creation and group sync run in one transaction; a uniqueness conflict retries once, so concurrent first sign-ins make one account. `auth_epoch` and disabled state are read in that transaction. Local email and display name are not updated later.

**D5. Trusting verified email, except for admins.** Email linking applies to non-admin accounts. An account that is an admin at the time of the callback is never linked by email, because a reassigned mailbox, a misconfigured provider or a replaced issuer would otherwise hand over full access. It links through `POST /api/auth/oidc/link` (session, CSRF and current password), which starts a flow bound to that session; the callback requires the same live session and binds `(issuer, subject)` to that user without matching email. Allowed domains and one identity per issuer still apply. Providers that omit `email_verified` cannot link by email or create accounts; document the claim configuration instead of adding a trust-unverified switch. A changed issuer is a new issuer: old links are ignored, non-admins relink by email, and admins link again while signed in with a password. A passwordless admin needs another admin to reset their password first. Each `user_identities` row stores `verified_email` and `verified_at`, rewritten or cleared at every sign-in or link; later features that must tie an address to a person read the row for the current issuer.

**D6. Sessions record `auth_method` and, for SSO, `oidc_issuer`.** `loadSession` rejects SSO sessions past the maximum age, when SSO is off or when their issuer is not the configured one, and non-admin password sessions when password sign-in is limited. Existing sessions default to `password`. Epoch rules still apply, so disable and reset end SSO sessions too. Password login always performs one argon2 verification, using `dummyVerify` when the account is unknown or has no password, before applying the admins-only policy, so refusals take comparable time.

**D7. Group sync with provenance.** `group_members.sso_managed` marks memberships SSO controls; it is keyed by group id, so renames do not lose track. At sign-in, resolve map names to group ids; add claimed mapped memberships and mark them managed, including one an admin had added by hand; remove unclaimed memberships of mapped groups and any managed membership of a group no longer mapped. At startup with SSO configured, delete managed memberships whose group id no map entry resolves to, so removing a mapping or renaming a group takes effect for users who never sign in again. With SSO unconfigured nothing is reconciled, so turning SSO off for recovery does not strip access; admins can see and remove the marked memberships. Only existing groups named in the map are ever added. Missing claims, including provider overage indirections, count as empty, so failures remove access instead of keeping stale access. Matching is exact on a string or string-array claim.

**D8. Errors** redirect to `/login?error=<code>` with a fixed set of codes and messages. A disabled account, an unlinked admin and a subject conflict share one code, `refused`, whose message includes the generic hint to sign in with a password and link from Account; provider text is never reflected. Details go to the server log without tokens, codes or secrets.

## Risks / Trade-offs

- [A provider lets people assert verified emails they do not own, enabling account takeover] → Documented trust requirement; allowed domains narrow it.
- [Users removed at the provider keep access until their session ends] → 24-hour default maximum; admins can disable the account at once. Schedules owned by them keep running until the account is disabled; document this.
- [Admins-only mode with no admin password] → Startup logs a warning when no active admin has a password; recovery is setting the policy back to `all`.
- [A non-admin account is linked by email and later promoted] → The link was made with non-admin rights and stays bound to that subject; admins see linked accounts in File › Users.
- [A typo in the group map removes memberships at startup] → They return at each user's next sign-in; removals are logged with counts.
- [A wrong group map silently removes access] → Warnings for unknown groups and missing claims, and managed markers in the UI.

## Migration Plan

An additive migration (including `group_members.sso_managed` and the session issuer) plus dropping `NOT NULL` on `password_hash`. SSO is off until configured. To turn it off, unset the OIDC variables and the password policy; SSO-only users then need an admin to set passwords.
