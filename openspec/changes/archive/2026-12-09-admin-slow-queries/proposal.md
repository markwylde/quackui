# Proposal

## Why

Admins can't see which reports and models use the most query time, which queries fail, or what is running right now. Prometheus metrics give totals per outcome but nothing per report or model, and a stuck or runaway query can only be stopped by whoever started it.

## What Changes

- Every query QuackUI runs in DuckDB is recorded in Postgres while it waits, while it runs and when it ends: model, report (when known), origin (app, API token, report run, live export, share link or embed), status, error code and message, time waiting for a slot, total duration, row count and the shown SQL (capped at 8 KiB). Cache hits, SQL previews and queries refused before they wait for a slot (`busy`, invalid specs, models that can't run) are not recorded. Nothing says who ran a query.
- Recording never fails, delays or changes the query it records.
- The app names the report for every query it runs for one (opening, prompts, filter pickers, drill-through, Refresh data), so its queries are attributed to the report. `POST /api/models/:id/query` and `/query/batch` accept an optional `reportId`; it must name a report on that model the caller can view, otherwise the request is refused with 404. Runs, live exports, share links and embeds attribute their queries themselves.
- A new admin-only **File › Queries** page at `/admin/queries` shows:
  - **Status**: query slots running and waiting on this instance (with their limits), active queries across instances, report runs queued and running, and the result cache (entries, size against its cap, TTL, hits).
  - **Active** queries, refreshed every 5 seconds, each with a **Cancel** button.
  - **Slowest** and **Failing** queries in a window of 24 hours, 7 days or 30 days.
  - **Reports** and **Models** ranked by total query time in the window, with query count, average and longest duration and failures.
- Admins can cancel a waiting or running query (`POST /api/queries/:id/cancel`), on any API instance. Signed-in callers and tokens get 409 `query_cancelled`; a report run records the block as failed with that message and carries on with the next block; share links and embeds fail as their other unavailable views do. Each cancel is recorded in the audit log, in the same transaction as the cancel request.
- Records are deleted 30 days after they end; records left active by an instance that stopped are ended as `lost` by a per-minute sweep.
- Browser commands `queries.status`, `queries.list` and `queries.cancel` (with confirmation; admins only); `workspace.openFile` refuses the Queries page to non-admins.

## Capabilities

### New Capabilities
- `query-monitoring`: what is recorded about query executions and for how long, attribution to reports and models, the status, list and cancel endpoints, admin cancellation and the File › Queries page.

### Modified Capabilities
- `app-shell`: Primary navigation lists Queries among the admin-only File pages, at `/admin/queries`.
- `browser-commands`: new admin-only `queries.status`, `queries.list` and `queries.cancel` commands.
- `audit-log`: records an admin cancelling a query.

## Impact

- `apps/api`: migration `0027_query_log.sql`; a query recorder and cancel registry wired into `QueryService.execute` and the `Limiter`, with an execution context (origin, report, run) threaded from the query routes, `RunService` and `ExportService` (live exports, share links, embeds); query monitoring routes; a cross-instance cancel poll; per-minute `lost` sweep and hourly purge jobs; shutdown flush.
- `packages/shared`: optional `reportId` on the query and batch requests; query monitoring schemas; `query.cancel` audit action.
- `apps/web`: report queries send their report id; File › Queries page and menu entry (admins only); browser commands; audit label.
- No new dependency; no API token scope (session only, like Usage and the audit log).
