# Tasks

## 1. Access and storage

- [x] 1.1 Add migration `0020_share_links.sql` (`share_links`, `share_settings`) and `packages/shared/src/share.ts` schemas with audit actions; verify with typecheck and migration tests
- [x] 1.2 Add the link principal (`Actor.group`, `actorGroups(actor)`, `levelsQuery`, `rowAccessFor` and other group lookups using it); verify with tests that rows, columns (a grant of the group only), attributes and model use follow the group plus Everyone only, and that existing access tests pass
- [x] 1.3 Add `share/links.ts`: create, list, revoke, `LinkChecks.stopped`, cleanup in `auth.cleanup`; verify with tests for hash-only storage, expiry bounds, the 50 limit under concurrency, group rules (own, Everyone, unknown, without model use, admin any) answers, each way a link stops and resumes, removal with its report, group or creator, the 30-day cleanup, and audit entries that roll back with the change

## 2. API

- [x] 2.1 Generalise `beginAttempts` in `auth/ratelimit.ts`; verify existing login rate limit tests pass and new tests cover three keys and concurrent attempts
- [x] 2.2 Split `fromReport` and `produce` and add `fromShare` with its limiter and allowlisted `ShareView`; verify existing export tests pass and new tests assert the serialized response for filters, calculations, SQL, all-failing and content-only reports, hidden and masked fields, sections, images and answers
- [x] 2.3 Add `POST /api/share/view`; verify with tests for one 404 body in every stopped case (off, expired, revoked, creator disabled or demoted or out of group, report moved), password required and wrong, 429 limits, stopping and policy changes during a view, audit failure, busy limiters, ignored and password-change sessions, `no-store`, and Origin check
- [x] 2.4 Add `/api/reports/:id/share-links`, `/api/share-links/:id`, `/api/share-links` and `/api/share-settings`; verify with tests for permissions, hidden reports, group names shown only to members and admins, no-change settings saves, API tokens refused
- [x] 2.5 Count removed links in the group deletion audit entry; verify with a test
- [x] 2.6 Extend the proxy's long-route timeout to the share view in `apps/web/server.ts`; verify with its tests

## 3. Interface

- [x] 3.1 Add the `/share` page with password form and error states, drawing `PrintLayout` with data-URL images; verify with component tests for each state, and that its only API call is the view
- [x] 3.2 Add the Share dialog and its ribbon action in Reading; verify with component tests for required group, off with existing links, limited notices, show-once address and kept answers
- [x] 3.3 Add File › Share links for admins; verify with component tests for setting confirmation, list and revoke, and audit labels for the new actions
- [x] 3.4 Add `reports.shareLinks`, `reports.revokeShareLink`, `shareLinks.list`, `shareLinks.settings`, `shareLinks.setSettings` commands and their coverage entries; verify with the coverage and command tests
- [x] 3.5 Document share links, group access and the setting in `README.md`; verify the documented steps against a running stack

## 4. Integration

- [x] 4.1 Add an e2e test: admin turns links on, creates a password link, a signed-out browser opens it, it is revoked and no longer opens; screenshots of dialog, page and admin page in light and dark; verify with `scripts/e2e.sh`
- [x] 4.2 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; verify all pass, and `openspec validate --all`

## Workflow follow-up

- Archive the change after it is merged.
