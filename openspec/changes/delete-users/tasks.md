# Tasks

## 1. Contracts

- [x] 1.1 Add `DeleteUserRequestSchema` (`{ content: "transfer", transferTo }` | `{ content: "delete" }`), `UserDeletionSummarySchema` and the `user.delete` audit action to `packages/shared`; verify `scripts/bun.sh run typecheck` passes

## 2. API

- [x] 2.1 Extract the last-admin and password-admin checks from `PATCH /api/users/:id` into a helper shared with deletion; verify existing users tests still pass
- [x] 2.2 Add `GET /api/users/:id/deletion` (admin, no token scope) returning report, folder, schedule, token and share link counts; verify with an integration test in `apps/api/test/user-delete.test.ts`
- [x] 2.3 Add `DELETE /api/users/:id` and the deletion service with the D3 lock order: caller re-check, self-deletion 409, last-admin and password-admin 409, recipient validation 400, unknown 404, tokens refused; verify each with integration tests, including two admins deleting each other concurrently (one 204, one 409) and the password-admin case
- [x] 2.4 Implement transfer (D4, D5): recipient root created if missing, "Transferred reports" subfolder with a numbered name on clash, depth check (`folder_too_deep`), tree re-parented, schedules re-owned with `config_rev` bumped, per-item audit entries; verify with tests (ids kept, recipient sees the reports, recipient owns the schedules, name clash numbered, too-deep refused with nothing changed, empty tree adds nothing, user with no root)
- [x] 2.5 Implement delete (D5): pending deliveries of deleted schedules cancelled, owned schedules on shared reports deleted, tree reports and folders deleted deepest first, per-item audit entries, pg-boss entries unregistered after commit; verify with tests (shared report kept, schedules gone, no folder of the user left, report.delete entries)
- [x] 2.6 Implement run cancellation (D6) with a transaction-scoped cancel helper in `RunService`; verify a queued manual run and a queued scheduled run of the user end `cancelled` with no query, under both content choices
- [x] 2.7 Implement delivery and personal-data cleanup (D7): recipients lists, delivery sender/target, login attempts, run logs, audit pseudonymisation, `user.delete` entry; an email delivery left with no recipients is removed; verify with tests that no `audit_log`, `deliveries`, `schedule_deliveries` or `run_logs` row text contains the user's email or name afterwards while the rows remain, and sessions, tokens and share links are gone

## 3. Web

- [x] 3.1 Add `api.userDeletion` and `api.deleteUser` and a Delete user action plus dialog to File › Users (disabled with a reason for self; counts; transfer select or delete; inline server errors; the user leaves the list); verify with `apps/web/src/users.test.tsx`
- [x] 3.2 Add the `user.delete` label to `apps/web/src/lib/audit.ts`; verify the audit page test still passes
- [x] 3.3 Add `users.deletion` and `users.delete` browser commands (delete asks the same confirmation) and map them in `browser-command-coverage.json`; verify `coverage.test.ts` and command tests for transfer, delete and decline

## 4. Docs and integration

- [x] 4.1 Document deleting users in README (File › Users, transfer or delete, what is kept and removed); verify the text matches the behaviour
- [x] 4.2 Add an e2e test that deletes a user with transfer from File › Users and capture screenshots (light and dark); verify `scripts/e2e.sh` passes
- [x] 4.3 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; verify all pass

## Workflow follow-up

- Archive the change after merge (`/openspec-archive-change`).
