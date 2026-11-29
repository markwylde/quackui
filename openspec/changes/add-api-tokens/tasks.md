# Tasks

## 1. Storage and authentication

- [x] 1.1 Add token schemas and scopes to `packages/shared` and migration `0014_api_tokens.sql`; verify with typecheck and the migration tests
- [x] 1.2 Add `auth/tokens.ts` (create, list, revoke, load, cleanup); verify with integration tests for hash-only storage, expiry, last use, the 50 limit under concurrency (expired ones not counted), refusal while a password change is due, and removal by the hourly `auth.cleanup` job
- [x] 1.3 Authenticate tokens and enforce the route's scope in `handler()`, with nullable `sessionId`; verify with tests for token-only auth, ignored cookies, malformed tokens and foreign `Authorization` headers, origin exemption, public routes, disabled owners, scope refusals and write including read
- [x] 1.4 Give each existing route a scope in one table or leave it session only; verify with tests of the session-only list and of an unknown route in the table

## 2. Management API

- [x] 2.1 Add `/api/tokens`, `/api/tokens/:id`, `/api/users/:id/tokens` and `/api/users/:id/tokens/:tokenId`; verify with tests for permissions, validation, other users' tokens and refusal of tokens
- [x] 2.2 Revoke tokens on disable and admin password reset; verify with tests for both, re-enable, own password change, an epoch bumped without deleting tokens, and creation racing a disable and a reset
- [x] 2.3 Verify owner access with tests: demotion, model grant removal and row security apply to the token's next request
- [x] 2.4 Document tokens, scopes and SSO and schedule implications in `README.md`; verify the documented curl command against a running stack

## 3. Interface

- [x] 3.1 Add the API tokens panel to File › Account (create, show once, copy, revoke); verify with component tests
- [x] 3.2 Show and revoke a user's tokens in File › Users; verify with component tests
- [x] 3.3 Add `tokens.list`, `tokens.revoke`, `users.tokens` and `users.revokeToken` browser commands and map them in `browser-command-coverage.json`; verify with the coverage and session command tests

## 4. Integration

- [x] 4.1 Add an e2e test that creates a token in the UI, calls the API through the public web service with it, then revokes it and sees 401; capture light and dark screenshots; verify with `scripts/e2e.sh`
- [ ] 4.2 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; verify all pass
