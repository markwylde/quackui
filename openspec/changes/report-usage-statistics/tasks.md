# Tasks

## 1. Storage and contracts

- [x] 1.1 Add `apps/api/migrations/0025_usage.sql` (day and last-used tables with cascades, `usage_settings`, run backfill of queued runs within 400 days and `last_run_at` over all); verify with an integration test covering backfill counts, excluded skipped/owner-unavailable turns, a run older than 400 days, `recording_since`, and cascade on report and model delete
- [x] 1.2 Add usage schemas to `packages/shared` (window enum with default 30, report and model usage rows and responses); verify typecheck passes

## 2. Recording

- [x] 2.1 Add the fire-and-forget `UsageRecorder` in `apps/api/src/usage/` (view, run, query increments, GREATEST last-used, ignored 23503, logged errors, `flush()` for tests) and wire it into app deps; verify with tests that counts and last-used times update and a failing write neither throws nor delays
- [x] 2.2 Add `POST /api/reports/:id/views` (viewer, 404 when hidden, 204); verify counted, hidden, unknown, signed-out, API-token and cross-origin cases; add it to the access route inventory, audit `EXEMPT` list and token-refusal list in the existing tests
- [x] 2.3 Count successful share link and embed views after release; verify a successful view counts, refused ones (wrong password, expired, invalid token) don't, and a failing recorder still serves the view
- [x] 2.4 Count runs in `RunService.start` after commit and in `ScheduleService.fire` after it returns `"started"`; verify manual and scheduled runs count, skipped, owner-unavailable and refused runs don't, and a failing recorder doesn't stop the run
- [x] 2.5 Count queries in `/query` and `/query/batch` (results only, via a result count from `runBatch`); verify a batch with one failure adds two of three, `/query/sql` and a hidden model add none

## 3. Reading and retention

- [x] 3.1 Add `GET /api/usage/reports` and `GET /api/usage/models` (admin, session only) in `apps/api/src/usage/routes.ts`, wired into `app.ts`; verify windows and default, sums over several reports and days (no fan-out), last-used, unused rules at the window boundary, private subfolder reports, 400 for a bad window, 401, 403 for viewers, editors and API tokens; add them to the route inventories in existing tests
- [x] 3.2 Add the hourly `stately` prune of day rows older than 400 days in `jobs.ts`; verify both tables at the 400/401-day boundary and that last-used times stay

## 4. Web

- [ ] 4.1 Add the usage API methods and query keys; post a view once per tab when first shown (active, workspace visible, loaded, not forbidden), ignoring failures; verify with component tests for opening, switching back, background restored tabs and the not-authorised Editing address
- [ ] 4.2 Add optional column sorting to `DataGrid` (header buttons, `aria-sort`); verify with a component test
- [ ] 4.3 Add File › Usage at `/admin/usage` (route, File menu, FileView), with window, Reports/Models switch, search, sort, Unused badge and filter, address state, recording-since notice and open on double-click/Enter; verify with component tests and update the admin menu list in `app.test.tsx` and `routes.test.ts`, including non-admin direct access
- [ ] 4.4 Add `usage.reports` and `usage.models` browser commands, the `usage` admin guard in `workspace.openFile`, and coverage JSON entries; verify `coverage.test.ts` and a command test for an editor's permission error
- [ ] 4.5 Extend e2e coverage for the Usage page and capture light and dark screenshots; verify `scripts/e2e.sh` passes

## 5. Integration check

- [ ] 5.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; all pass

## Workflow follow-up

- Archive the change after merge.
