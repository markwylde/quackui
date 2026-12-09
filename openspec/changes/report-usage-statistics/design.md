# Design

## Context

Reports are fetched with `GET /api/reports/:id`, which React Query refetches after edits, restores and access changes, so it can't stand for a view. Open tabs persist in localStorage and every tab stays mounted (hidden) — including while a File page is shown — so mounting is not "shown" either. Queries reach `/api/models/:id/query` and `/query/batch` (sessions and `data:read` tokens) without a report id; batches answer 200 with a per-query `{ result }` or `{ error }`. Runs are queued in `RunService.enqueue`, called by `RunService.start` (manual) and by `ScheduleService.fire` inside its own transaction; skipped and owner-unavailable turns are inserted directly by `fire` without a job. Share links and embeds serve a whole report through one public `POST .../view` per page load. Routes not listed in `TOKEN_ROUTES` refuse API tokens (403), as the audit log does.

## Goals / Non-Goals

**Goals:** cheap, anonymous counting that can neither break nor delay the counted request; one fast admin read over all reports and models for a window.

**Non-Goals:** per-user or per-group usage, distinct viewers, usage charts over time, CSV export, usage in the report preview or for non-admins, counting exports or deliveries (both are in the audit log).

## Decisions

1. **Explicit view endpoint, posted when a tab is first shown.** `POST /api/reports/:id/views` (viewer, session only, CSRF via `handler()`, 204) checks view access with `requireReport`; hidden or unknown answers 404. The web posts it once per tab instance (a ref keyed by the document id) when the tab is the active one, the File view is not covering the workspace, the report and model have loaded, and the document isn't showing not-authorised. Failures are ignored. Alternatives: counting `GET /api/reports/:id` (overcounts on refetch) or mount (counts restored background tabs, StrictMode double mounts).
2. **Daily aggregate tables, no identities.**
   - `report_usage_days (report_id → reports ON DELETE CASCADE, day date, views int, runs int, PK (report_id, day))`
   - `model_usage_days (model_id → models ON DELETE CASCADE, day date, queries int, PK (model_id, day))`
   - `report_usage (report_id PK → reports CASCADE, last_viewed_at, last_run_at)`, `model_usage (model_id PK → models CASCADE, last_queried_at)`
   - `usage_settings (singleton, recording_since timestamptz)`, set by the migration.
   One statement per event: a CTE upserting the day row then the last-used row (always in that order for every kind, so concurrent view and run upserts lock in the same order), `day = (now() AT TIME ZONE 'UTC')::date`, last-used set with `GREATEST(existing, now())`. Distinct viewers would need per-person rows, which the issue's privacy line rules out.
3. **Fire-and-forget recording.** `UsageRecorder` methods start the statement and return immediately (`void promise.catch(log)`); FK violations (`23503`, item deleted meanwhile) are ignored silently, other errors logged with `log.warn`. Tests await a `flush()` that resolves pending writes.
4. **Where counts happen.**
   - Views: the views endpoint; share and embed `view()` after the view is released (success path only).
   - Runs: `RunService.start` after its own transaction commits; `ScheduleService.fire` after `sql.begin` returns `"started"`. Never inside `enqueue`, whose transaction may belong to `fire`.
   - Queries: `/query` after a result; `/query/batch` counts outcomes with a `result`. `runBatch` returns its JSON text plus the number of results so the route needn't reparse. `/query/sql` doesn't count. Runs, share and embed views execute through other paths, so they aren't double-counted.
5. **Reads computed in SQL with pre-aggregation.** `from = today_utc - (N-1)`; `fromTs = from::timestamp AT TIME ZONE 'UTC'` for comparisons with `created_at`. Report rows: reports ⟕ (sum of day rows since `from` grouped by report) ⟕ `report_usage` ⟕ models. Model rows: models ⟕ (report counts and sums grouped by model, from the report aggregate) ⟕ (sum of `model_usage_days` grouped by model) ⟕ `model_usage` ⟕ (max report last-used per model) — each aggregated in its own CTE before joining, so nothing fans out. `unused = views + runs (+ queries) = 0 AND created_at < fromTs`. Reports return `folderId`; the page labels folders with the existing `folderPath`/`folderLabel` helpers over the admin's folder list, so private roots read "<name>’s reports" as elsewhere. `days` is optional (default 30), a zod enum of 7|30|90|365. No paging.
6. **Retention.** A `stately` hourly pg-boss job deletes `day < today_utc - 400` from both day tables. Last-used rows are kept.
7. **Backfill** in the migration from `report_runs WHERE job_id IS NOT NULL` (queued runs; skipped and owner-unavailable turns have none): day counts for `queued_at` within 400 days, grouped by report and UTC day; `last_run_at = max(queued_at)` over all stored runs.
8. **Page.** `FilePage` "usage" at `/admin/usage`, admin role, in the admin group of the File menu after Audit log. Window select, Reports/Models switch, search, "Unused only" checkbox; `days`, `list` and `unused` in the address like the audit page. The table is the File-list `DataGrid`, extended with optional per-column sort (header buttons with `aria-sort`); default sort last used ascending with never first. Unused rows get an "Unused" badge. Double-click/Enter opens the report or model document. A notice "Views and queries are counted since <date>" shows when `recordingSince > from`; the window label says "days (UTC)".
9. **Browser commands.** `usage.reports` and `usage.models` in `resources.ts` with admin availability; `workspace.openFile`'s admin page list gains `usage`; coverage JSON lists them under "File / Usage".

## Risks / Trade-offs

- [Hot rows under heavy viewing] → one row per report per day; a single short statement outside other transactions.
- [Share page reloads count again] → accepted: each time the report is shown is a view.
- [UTC days differ from the admin's day] → windows are whole UTC days, labelled as such.
- [No pre-upgrade views or queries] → the page states when recording began.
- [Lost counts if the process dies mid-write] → accepted for best-effort statistics.

## Migration Plan

`0026_usage.sql` creates the tables, sets `recording_since = now()`, and backfills runs. Rollback is dropping the tables; nothing else reads them.
