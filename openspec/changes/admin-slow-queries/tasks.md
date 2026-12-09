# Tasks

## 1. Storage and contracts

- [x] 1.1 Add `apps/api/migrations/0027_query_log.sql` (table, checks and indexes per design D1; model cascade, report set null); verify with an integration test that inserts records, deletes a report (record kept with no report) and a model (records gone), and rejects an unknown status or origin
- [x] 1.2 Add optional `reportId` to `RunQueryRequestSchema` and `QueryBatchRequestSchema`, query monitoring schemas (window enum `24h|7d|30d` default `7d`, list enum, statuses, origins, record, active, ranking and status responses) and the `query.cancel` audit action (kind `edit`) to `packages/shared`, with its label in `apps/web/src/lib/audit.ts`; verify with schema tests, `audit.test.tsx` and typecheck

## 2. Recording

- [x] 2.1 Add `QueryRecorder` in `apps/api/src/query/recorder.ts` (start/running/end/inserted/flush, per-execution ordered fire-and-forget writes, 10 000 pending cap, UTF-8-safe 8 KiB SQL truncation with NUL removal, logged and swallowed errors), flushed in `main.ts` shutdown and `test/harness.ts` `close()`; verify with tests for ordered writes, a failing write that neither throws nor delays, the cap and truncation
- [x] 2.2 Add the `onWait` hook to `Limiter.acquire` (called only when queued, after the busy and abort checks); verify with limiter unit tests that immediate acquisition, `busy` and a pre-aborted signal don't call it and a queued caller does
- [x] 2.3 Thread `QueryContext` through `QueryService.execute`, `run`, `batch`/`runBatchCounted`/`pinnedBatch`, `prepare` and `QueryRunner.prepare`, and record every execution with its mapped status (`ok|failed|timeout|cancelled`, error code and message); verify with integration tests for ok, an uncontended query (no `waiting` write), a queued query (`waiting` then `running`), query_out_of_memory as failed, timeout while waiting and while running, client abort, and no record for a cache hit, `busy`, an invalid spec or a model needing review
- [x] 2.4 Pass context from the query routes (`ctx.apiToken` → `api`, else `app`), `RunService.runQuery` (`run`, report, run id), `ExportService.fromReport` (`export`) and `fromShare` (`share` from `share/routes.ts`, `embed` from `embed/routes.ts`), and give `ExportService`'s deadline abort the reason `"timeout"`; verify with tests that a run's, a live export's, a share view's and an embed view's records carry their report and origin, an API token query is `api`, and an export deadline records `timeout`
- [x] 2.5 Check `reportId` on `POST /api/models/:id/query` and `/query/batch` (report exists, same model, viewable; else 404 before any query) and attribute records to it; verify with tests for a matching report, another model's report, a hidden report, an unknown id and an omitted id on both routes
- [x] 2.6 Send the report id from the web app: `api.runQuery` and `api.runQueryBatch` take an optional `reportId`, passed by `components/report/results.ts`, `filters.tsx`, `through.tsx` and `useReportRefresh` (from `ReportDocument` and `ReportEditing`); verify with component tests that open, filter-picker, drill-through and Refresh data requests carry the report id

## 3. Cancelling

- [x] 3.1 Add the per-process cancel registry (`AbortSignal.any` with a per-execution controller, admin cancel detected by the controller) and map it to 409 `query_cancelled` while waiting and while running, ending the record `admin_cancelled`; map `query_cancelled` to the `cancelled` metrics outcome in `queryOutcome`; verify with tests that a waiting query leaves the queue, a running one stops and frees its slot, a batch fails with `query_cancelled` and runs no further query, a run records that block as failed and ends partial, a live export fails with `query_cancelled`, a share view answers its unavailable error, and the metrics outcome is `cancelled`
- [x] 3.2 Add the cross-instance cancel poll (1 s, only while the registry is non-empty), stopped on shutdown and in the test harness; verify with a test that a cancel flagged in Postgres for a local query stops it within 5 seconds without the route aborting it locally
- [x] 3.3 Add `POST /api/queries/:id/cancel` (admin, session only, CSRF; waits for a local insert; `SELECT … FOR UPDATE`; 204, 404 unknown or non-UUID, 409 `query_finished`, idempotent repeat; `query.cancel` audit entry in the same transaction) in `apps/api/src/query/monitor-routes.ts`; verify with tests for the happy path and its audit entry (with and without a report, waiting and running), ended, unknown and non-UUID ids and a repeat (no new entry), 401, 403 for editors and API tokens, cross-origin refusal; add the route to the access route inventory, audit and token-refusal lists in existing tests

## 4. Reading and retention

- [x] 4.1 Add `GET /api/queries/status`, `/active`, `/slowest`, `/failing`, `/reports`, `/models` (admin, session only) in `monitor-routes.ts`, wired into `app.ts`; verify with integration tests for windows and default, 400 for a bad window, ordering and the 200 and 500 caps, failing statuses, lost rows excluded from slowest and ranked last with a zero total, ranking sums with no fan-out and the no-report row, stale active rows hidden before the sweep, names joined at read time, status counts (slots, active across instances, runs, cache on/off), 401 and 403 for editors and tokens; add the routes to the route inventories in existing tests
- [x] 4.2 Add the per-minute `stately` `query-log.sweep` (`lost` for active rows older than timeout + 60 s) and the hourly `stately` `query-log.purge` (ended over 30 days ago) in `jobs.ts`; verify with tests that a stale active row becomes `lost` with no duration while a fresh one stays, and at the 30-day boundary

## 5. Web

- [x] 5.1 Add the query monitoring API methods and query keys, and File › Queries at `/admin/queries` (route, File menu with `Gauge`, FileView) with the status strip, Active/Slowest/Failing/Reports/Models switch (Active default), window selector, 5-second refresh of status and of Active while chosen, detail panel, Cancel with confirmation (success and 409 both refresh; 409 message), address state with fallback and opening report/model rows (none for the no-report row); verify with component tests and update the admin menu lists in `apps/web/src/app.test.tsx` and `apps/web/src/shell/routes.test.ts`, including non-admin direct access
- [x] 5.2 Add `queries.status`, `queries.list` and `queries.cancel` (pending decision) in `apps/web/src/browser/resources.ts`, the `queries` admin guard in `workspace.openFile`, and coverage JSON entries; verify `coverage.test.ts` and command tests for listing, a confirmed and a declined cancel, `query_finished`, and an editor's permission error
- [ ] 5.3 Extend e2e coverage for the Queries page (status, slowest list after opening a report, SQL detail, report ranking) and capture light and dark screenshots; verify `scripts/e2e.sh` passes

## 6. Integration check

- [ ] 6.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; all pass

## Workflow follow-up

- Archive the change after merge.
