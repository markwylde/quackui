# Design

## Context

See proposal.md for why. Every read path takes an `Actor` (`{id, role}`) and resolves groups from its id, so access rules have no notion of a caller without an account. `ExportService` can already compute a whole report server-side into a `RenderPayload` that `PrintLayout` draws without further requests. Row and column access is resolved in `rowAccessFor`, model use in `usableModels`, report edit in `canEditSchedules`.

## Goals / Non-Goals

**Goals:** one unauthenticated endpoint; no second implementation of access rules; a link can never show more than its creator could see.

**Non-Goals:** interactivity, per-link rows, embedding (framing stays denied), QR codes or emailing links, caching views.

## Decisions

- **D1: view as one group, through the existing rules.** `Actor` gains an optional `group` (a link principal): `{id: NIL_UUID, role: "viewer", group}`. `actorGroups` takes the actor and returns Everyone plus that group for it; the nil id matches no membership, attribute or private folder. `rowAccessFor`, `levelsQuery`, `usableModels` and `folderLevels` then apply unchanged, and `rowAccessFor` takes its group list from `actorGroups` rather than its own copy. Because the creator is in the group (or an admin), the link's rows and columns are a subset of theirs: rules and grants only add. Callers that take a user id for groups (`levelsQuery`, `folderLevels`, `usableModels`, `sourceColumnAccess`, `withheldColumns`) take the actor. Rejected: view as creator (an admin's link would expose everything), conditions per link (a second rule editor).
- **D2: the creator is checked on every view**, not copied: `canEditSchedules(creator, report)`, membership or admin, and `usableModels` of the link principal. This is one SQL-backed function `LinkChecks.stopped` used by views, lists and the admin page. Folder view is not asked of the group: the creator publishes what they can edit.
- **D3: one public endpoint, `POST /api/share/view` `{secret, password?}`**, `access: "public"`, so no session is read and the origin check stays. POST with the secret in the body keeps it out of paths and access logs. The page address is `/share#<secret>`: fragments are not sent in requests or referrers. No cookie or share session: the page holds the password in memory only, so reloading asks again.
- **D4: secrets like API tokens.** `newToken()` (256 bits) stored as sha256; password with `Bun.password` argon2id. Revoking deletes the row; expired rows stay 30 days and `auth.cleanup` removes them. The creator's `auth_epoch` is not recorded: D2 already stops links of disabled creators, and a password reset should not silently end a customer's link.
- **D5: order of checks on a view:** at most 4 lookups at once over all requests (32 waiting); load by hash with setting, expiry and `LinkChecks.stopped` → one 404; then password limits, then password (argon2 behind a limiter of 2 running and 16 waiting over all links), then the view limit, then the query. Password attempts are counted before the argon2 check and forgiven on success. Limits reuse `login_attempts` through a generalised `beginAttempts([{key, limit}])`; keys are `share:<id>:<ip>`, `share:<id>` and `share-view:<id>:<ip>`.
- **D6: `ExportService.fromShare(principal, …)` returns the payload.** The batch planning of `fromReport` and the payload building of `produce` move into private helpers both use. `fromShare` skips `requireReport` (D2 replaces it) and holds its own `Limiter` (concurrency 2, queue 8) so link traffic can't use export slots. The response is built field by field (an allowlist, `ShareView` in `packages/shared`), not stripped: results keep columns, rows and cut flags; a failed data block becomes an empty table placeholder with its id, title, tab and box; labels only for fields of shown blocks and sections; facts only for prompts whose field the link has in full. Unlike an export, a report without any data is still returned. The page turns it into what `PrintLayout` draws.
- **D7: release check.** After the batch, one transaction locks the link row (`FOR UPDATE`), reruns the working check and compares the access key of the link principal with the one the batch loaded (`rowAccess` keys cover rows, columns and policy revisions), and the report revision with the one loaded, then writes the audit entry and `last_viewed_at`. Revoking locks the same row, so it either precedes (404) or follows a released view. `not_found` from the batch's own model check maps to the same 404.
- **D8: answers fail closed.** They are validated against the saved report at creation and again in the working check; ignoring one that no longer fits could show more than was shared, so the link stops instead. The field and operator of each answered prompt are kept too (`prompts`): an edit that keeps the id but turns `is` into `is not` stops the link.
- **D9: creating needs a session**, as token creation does: a link outlives the credential that made it. Routes are absent from `TOKEN_ROUTES`, and there is no create command.
- **D10: images as `data:` URLs on the share page.** The web CSP allows `img-src 'self' data:`, not `blob:`, so `PrintLayout` takes its assets as data URLs there. The payload already carries them; no image endpoint is opened.
- **D11: setting in a one-row table `share_settings`** (`enabled` default false), read in the view's own query so switching off is immediate. Env configuration was rejected: an admin must be able to stop all links without a restart.

## Risks / Trade-offs

- [The working check runs before any per-link limit] → at most 4 at once over all requests, 32 waiting, before the lookup so answers stay uniform.
- [A crosstab's row limit is applied when drawn, so rows past it are in the response] → they are within the link's data, and colour scales and totals use them.
- [Anyone holding the address sees the data until expiry] → mandatory expiry, optional password, revoke, audit, and the dialog says so.
- [Anonymous requests run queries] → 60 views per link and address, separate small limiter, existing timeouts, no cache. A distributed flood of one link can fill the link line but not export slots. Query workers are shared, as they are between signed-in users; at most two link queries run at once. Revoking ends it.
- [An attacker with the address locks password attempts for everyone via the 100 per link limit] → they need the secret; revoke and reissue.
- [Report layout fits paper, not phones] → accepted; the page scrolls horizontally.
- [A view through a group the editor belongs to may surprise an admin] → off by default, File › Share links lists every link with its group, views are audited.

## Migration Plan

Additive tables; rolling back leaves them unused and all links dead. The first upgrade creates the setting as off; re-upgrading keeps it.
