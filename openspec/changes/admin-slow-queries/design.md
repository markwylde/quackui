# Design

## Context

Every DuckDB query goes through `QueryService.execute` (`apps/api/src/query/service.ts`): it takes a slot from the in-process FIFO `Limiter`, runs the compiled SQL in a `Worker` via `runQueryWorker`, which already supports cancellation through an `AbortSignal` (DuckDB interrupt, Postgres server cancel, forced terminate after `CANCEL_GRACE_MS` plus `POSTGRES_CANCEL_GRACE_MS` for Postgres sources). Callers reach `execute` three ways:

- `run()` — `POST /api/models/:id/query`, with the cache in front. In the app every call is for a report: `components/report/results.ts` (open, prompts, editing, cross-filter), `filters.tsx` (value pickers) and `through.tsx` (drill-through);
- `batch()` — `runBatchCounted` for `POST /api/models/:id/query/batch` (Refresh data, `components/report/refresh.tsx`, via `useReportRefresh` from both `ReportDocument` and `ReportEditing`), and `pinnedBatch` for `ExportService.compute`, which serves live exports (`fromReport`) and share links and embeds (`fromShare`);
- `prepare().run` — report runs (`RunService.runQuery`, through the `QueryRunner` interface), which know their report and run.

Metrics carry no model or report labels by design. Several API instances may share one Postgres, so the limiter and workers are per process. File › Usage (`apps/web/src/file/UsagePage.tsx`, `apps/api/src/usage/`) sets the patterns for an admin-only, session-only page; `UsageRecorder` sets the pattern for fire-and-forget recording (bounded pending work, flushed on shutdown in `main.ts` and `test/harness.ts`).

## Goals / Non-Goals

**Goals:**
- One choke point for recording and cancelling: `execute`.
- Work with several API instances without new infrastructure.
- No effect on query latency or failure modes.

**Non-Goals:**
- Recording who ran a query (usage statistics are anonymous too; the audit log covers admin actions).
- Query plans, per-query memory, or recording cache hits.
- Changing limits, clearing the cache, or cancelling report runs from this page (runs have their own cancel).
- Live push updates; the page polls.

## Decisions

### D1. One `query_log` table, one row per execution

Migration `0027_query_log.sql`:

```
query_log(
  id uuid PRIMARY KEY,               -- UUIDv7 generated in the API
  model_id uuid NOT NULL REFERENCES models ON DELETE CASCADE,
  report_id uuid REFERENCES reports ON DELETE SET NULL,
  run_id uuid,                       -- no FK: runs are purged on their own schedule
  origin text NOT NULL CHECK (origin IN ('app','api','run','export','share','embed')),
  status text NOT NULL CHECK (status IN ('waiting','running','ok','failed','timeout','cancelled','admin_cancelled','lost')),
  queued_at timestamptz NOT NULL,
  started_at timestamptz, ended_at timestamptz,
  wait_ms int, duration_ms int, row_count int,
  error_code text, error text,
  sql text NOT NULL,
  cancel_requested_at timestamptz
)
```

Indexes: `(ended_at)` for windows and the purge (which deletes by `ended_at`), partial `(queued_at) WHERE ended_at IS NULL` for active lists and the `lost` sweep, `(report_id, ended_at)` and `(model_id, ended_at)` for rankings. No instance column: cancel polling selects by the ids each process holds (D5).

*Why not reuse `run_queries`?* It covers only runs and is purged with them. *Why not in-memory?* It wouldn't survive restarts, aggregate across instances, or rank 30 days.

### D2. Fire-and-forget recorder with ordered writes

`QueryRecorder` (`apps/api/src/query/recorder.ts`) has `start(entry)`, `running(id)`, `end(id, outcome)`, `inserted(id): Promise<void>`, `flush()`. Each execution's writes are chained on its own promise so `UPDATE`s never overtake the `INSERT`; `execute` never awaits the chain. Errors are logged (`warn`) and swallowed. At most 10 000 executions may have writes pending; beyond that new executions aren't recorded (logged once per burst), as `UsageRecorder` caps its pending work. `flush()` is awaited on shutdown in `main.ts` and in the test harness `close()`.

SQL is truncated to 8 KiB of UTF-8 without splitting a character, and NUL bytes are removed (Postgres `text` refuses them), as `audit/record.ts` does.

### D3. Admission hook on the `Limiter`

`Limiter.acquire(signal, waitMs, onWait?)` calls `onWait()` synchronously only when the caller is put in the waiting line — after the `busy` and pre-aborted checks. `execute` therefore:

1. creates the id and the cancel controller (D5);
2. calls `acquire` with `onWait = () => recorder.start({ status: 'waiting', … })`;
3. on acquiring: if it waited, `recorder.running(id)`; otherwise `recorder.start({ status: 'running', … })`. The uncontended path is two writes (insert, end);
4. on any failure after the record exists, `recorder.end` with the mapped status. A `busy` refusal or a pre-aborted request never creates a record.

### D4. Execution context threaded into `execute`

`execute(loaded, compiled, signal, context)` with `type QueryContext = { origin: 'app'|'api'|'run'|'export'|'share'|'embed'; reportId?: string; runId?: string }`.

- Query routes derive `origin` from `ctx.apiToken` (token → `api`, session → `app`) and pass the verified `reportId`.
- `run()` and `batch()`/`runBatchCounted`/`pinnedBatch` take it in their opts; `prepare(loaded, spec, asOf, context)`; `QueryRunner.prepare` in `runs/service.ts` gains the parameter.
- `RunService.runQuery` passes `{ origin: 'run', reportId, runId }`.
- `ExportService.compute` takes the context: `fromReport` passes `{ origin: 'export', reportId }`; `fromShare` gains an `origin: 'share' | 'embed'` argument, passed by `share/routes.ts` and `embed/routes.ts`.
- A missing context defaults to `{ origin: 'app' }`, so internal callers and tests keep compiling.

### D5. Optional `reportId` on query requests, checked before anything runs

`RunQueryRequestSchema` and `QueryBatchRequestSchema` gain `reportId: z.string().uuid().optional()`. The routes check it with `requireReport(sql, actor, id, "view")` and that the report's `model_id` equals the path's model, answering 404 `not_found` for any mismatch — the same answer as a hidden report. The web `api.runQuery` and `api.runQueryBatch` take an optional `reportId`; `results.ts`, `filters.tsx`, `through.tsx` and `useReportRefresh` (from both report documents) pass the report id. Clients that omit it keep working.

### D6. Cancel: local registry plus a Postgres flag polled by the owner

Each process keeps `Map<id, { controller, inserted }>` of its executions. Each execution's signal is `AbortSignal.any([callerSignal, controller.signal])`; `execute` decides "admin cancel" by `controller.signal.aborted`, not by the combined signal's reason.

`POST /api/queries/:id/cancel` (non-UUID id → 404):
1. Await the execution's writes queued so far on this instance, `recorder.settled(id)` (bounded, a few seconds; at once for an id it doesn't know), so a query started just now has its row and one that just ended has its ending.
2. In one transaction: `SELECT … FOR UPDATE` the row — none → 404; `ended_at` set → 409 `query_finished`; `cancel_requested_at` already set → 204 with no change; otherwise set `cancel_requested_at = now()` and write the `query.cancel` audit entry with `ctx.audit(tx, …)` (D9).
3. After commit, abort locally if the id is in the registry; otherwise the owner's poller does.
4. Answer 204.

The poller runs every 1 s only while the registry is non-empty: `SELECT id FROM query_log WHERE id IN (local ids) AND cancel_requested_at IS NOT NULL`. It is stopped on shutdown and in the test harness. With the worker's 2 s grace this meets 5 s for DuckDB, Parquet and CSV sources; a Postgres source that ignores the cancel gets the existing Postgres grace, as the spec allows.

Mapping: when `controller.signal.aborted`, `execute` throws `HttpError(409, "query_cancelled", "An admin cancelled the query")` — from the limiter wait and from the worker — and records `admin_cancelled`. `queryOutcome` maps `query_cancelled` to the metrics outcome `cancelled`. In `batch()` it is not a block-local error, so the batch fails with it. In `RunService.runQuery` the run's own signal isn't aborted, so the block is recorded as `error` with the message and the run continues. Share and embed routes' `publicFailure` already turn unknown errors into their unavailable answers; that stays.

*Alternatives:* `LISTEN/NOTIFY` (needs a dedicated connection and reconnection handling); a pg-boss job (heavier, adds latency).

### D7. Status endpoint

`GET /api/queries/status` returns:
- `slots`: `{ limit, running, waitingLimit, waiting }` from config and `limiter` — labelled "this instance";
- `active`: `{ waiting, running }` counted from `query_log` rows with `ended_at IS NULL` and `queued_at > now() - (timeout + 60 s)`, across instances;
- `runs`: `{ queued, running }` from `report_runs` (all instances) and `concurrencyPerInstance`;
- `cache`: `{ enabled, ttlSeconds, entries, bytes, capBytes, hits, expired }` from `query_cache` (`hits` = hits of current entries).

### D8. Lists, rankings, retention and `lost`

- `GET /api/queries/active` — active rows (same threshold as D7), oldest first, `LIMIT 500`, with `waitMs` and `elapsedMs` computed in SQL from `now()`.
- `GET /api/queries/slowest?window=24h|7d|30d` — ended in window, `duration_ms IS NOT NULL`, `ORDER BY duration_ms DESC LIMIT 200`.
- `GET /api/queries/failing?window=` — status in (`failed`,`timeout`,`lost`), ended in window, `ORDER BY ended_at DESC LIMIT 200`.
- `GET /api/queries/reports?window=` and `/models?window=` — `GROUP BY` with `count(*)`, `COALESCE(sum(duration_ms), 0)::bigint` (returned as a number), `avg`, `max`, failures, `max(ended_at)`; `ORDER BY total DESC NULLS LAST`. A `NULL` report is one "no report" row. Names are joined at read time.
- Window parsing follows `usage/routes.ts` (zod enum, 400 on a bad value).
- Jobs: a per-minute `stately` `query-log.sweep` ends active rows older than `timeout + 60 s` as `lost` (`ended_at = now()`, no duration); an hourly `stately` `query-log.purge` deletes rows with `ended_at < now() - 30 days`.

### D9. Audit

New action `query.cancel` under the `edit` kind in `packages/shared/src/audit.ts`, with a label in `apps/web/src/lib/audit.ts`. Item type `query`, item id the query id, item name the model's name, with ` / <report>` when there is one. Details `{ modelId, reportId, origin, status, ranMs }`, where `ranMs` is the time since it started waiting (`now() - queued_at`) and `status` says whether it was waiting or running. Written in the cancel transaction (D6), so the entry is committed exactly when the cancel request is, as "Entries match changes" requires.

### D10. Web page

`apps/web/src/file/QueriesPage.tsx` follows `UsagePage`: a status strip (Slots on this instance, Active, Runs, Cache), a segmented switch Active / Slowest / Failing / Reports / Models (Active default), the window selector (hidden for Active), and a `DataGrid`. Address state `?list=&window=` with fallback to defaults. TanStack Query: status polls every 5 s while mounted; Active polls every 5 s only while it is the chosen list. Selecting a query row shows a detail panel (SQL, error, timings); selecting a ranking row shows its numbers. Cancel uses the existing confirmation dialog; on success or 409 it invalidates active and status, and a 409 shows "The query already finished". Report and model rows open their documents on double-click/Enter; the no-report row does nothing. Menu icon `Gauge`.

### D11. Browser commands

`queries.status`, `queries.list({ list, window? })` and `queries.cancel({ id })` live in `apps/web/src/browser/resources.ts` beside `usage.*`, admin-guarded the same way; `queries.cancel` asks through `decisions.run` like the deletion commands. `workspace.openFile` gets the `queries` page in its admin guard. Coverage entries go in `browser-command-coverage.json` under "File / Queries".

### D12. Export deadline reason

`ExportService`'s deadline abort passes the reason `"timeout"` so a deadline-stopped query is recorded and counted as `timeout`, not `cancelled`.

## Risks / Trade-offs

- [Extra writes per query] → two small writes per uncontended query, fire-and-forget and capped; cache hits write nothing.
- [Slot counts are per instance] → labelled as such in API and UI; cross-instance active counts come from `query_log`.
- [A crashed instance leaves rows active] → hidden from active lists after timeout + 60 s, ended `lost` by the per-minute sweep.
- [SQL may show model structure] → only admins see it, as they can models; values are `$n` placeholders and predicates on columns withheld from the caller are already redacted in the shown SQL.
- [Cancel latency across instances] → ≤ 1 s poll plus the worker's grace.
- [Client-supplied report id] → verified against model and view access; a wrong id is 404.

## Migration Plan

Additive migration and optional request fields. Rollback: deploy the previous version; `query_log` is ignored. No backfill: the page starts empty.
