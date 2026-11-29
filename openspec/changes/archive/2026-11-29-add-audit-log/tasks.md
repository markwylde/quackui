# Tasks

## 1. Foundation

- [x] 1.1 Add `packages/shared/src/audit.ts` (actions, kinds, schemas, filters, retention bounds); verify with schema tests
- [x] 1.2 Add the migration and `apps/api/src/audit/` (record, `ctx.audit`, change helper, bounded details); verify a rolled-back change leaves no entry and a failing insert blocks its change
- [x] 1.3 Add list, export and settings routes and the purge job; verify filters, literal search, paging with equal times and bad cursors, 401/403/origin refusals, CSV guard, both 413s, no file when the export can't be recorded, retention bounds, 409 and purge with integration tests

## 2. Recording

- [x] 2.1 Record password and SSO sign-ins, refusals, sign-out, password change, linking, SSO group sync, reconciliation and bootstrap; verify each with tests, including that a refused sign-in's response is unchanged (also when its entry fails), 429 records nothing, a failed success entry leaves the old session and no new one, the IP is the proxy's, and a consumed callback that fails before claims is recorded
- [x] 2.2 Record users, groups, members, folder and model grants, row security and rules; verify from/to details, group deletion counts, overlap acknowledgement and that no-ops record nothing
- [x] 2.3 Record reports, folders, models, sources, schedules and destinations; verify entries hold no definition or secret and survive deletion, a schedule's owner change is recorded, and a failed upload entry leaves no file
- [x] 2.4 Record exports, manual sends, retries, tests and final delivery states; verify automatic retries and cancellations record nothing, manual retries do, and a failing entry after a send neither resends nor changes the outcome
- [x] 2.5 Add the route coverage test; verify it fails when a route is missing from both the recorded and the exempt list

## 3. Interface

- [x] 3.1 Add File › Audit log with filters, preview, paging, export and retention with confirmation, and the menu item for admins; verify with web tests, including days across a clock change and a 409
- [x] 3.2 Add browser commands and list filters and their coverage entries; verify with command tests that non-admins send no request and a cancelled confirmation saves nothing
- [x] 3.3 Document the audit log in `README.md`; verify it names what is recorded, retention and personal data
- [x] 3.4 Add an e2e test that changes a role and reads, filters and exports the entry; verify with `scripts/e2e.sh`

## 4. Integration

- [x] 4.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `scripts/e2e.sh`; verify all pass
