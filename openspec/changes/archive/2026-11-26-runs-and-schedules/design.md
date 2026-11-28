# Design

## Context

- Reports are run live in the viewer. Each block becomes one to four `QuerySpec`s (`blockQueries` in `packages/report`), which `QueryService.run` executes in a sandboxed worker, with a Postgres result cache.
- `QueryService.run` reloads the model's current version on every call.
- pg-boss 12.40 (the version in `bun.lock`) already runs the housekeeping queues in `apps/api/src/jobs.ts`.
- The Runs navigation entry shows a coming-soon page.
- The deployment is a single API container. Multiple API replicas are out of scope, as they are for the rest of the app.

## Goals / Non-Goals

**Goals:**
- manual and scheduled runs through pg-boss;
- durable history with bounded snapshots, SQL, timings and logs;
- safe cancellation, retention, and screens to browse runs and manage schedules.

**Non-goals:**
- delivering results anywhere (email, files, webhooks);
- exports and alerting;
- multiple API replicas;
- a report-wide data transaction: each query reads the files as they are when it runs.

## Decisions

### D1. Tables (migration `0006_runs.sql`)

**`report_schedules`:**
- `id`, `report_id` (cascades on delete), `name` (unique per report, ignoring case), `cron`, `timezone`;
- `answers jsonb`, `enabled`, `created_by`, `updated_by`, timestamps.

**`report_runs`:**
- **Identity and trigger:** `id`, `report_id` (cascades on delete), `report_name`, `trigger` (`manual` | `schedule`), `schedule_id` (set null on delete), `schedule_name`, `scheduled_for`, `trigger_job_id` (unique when set), `requested_by` (set null on delete).
- **Outcome:** `status`, `error_code`, `error`, `cancel_requested_at`.
- **What ran:** `answers jsonb`, `definition jsonb`, `labels jsonb`, `report_revision`, `model_id`, `model_version`.
- **Queue and timing:** `job_id`, `stored_bytes`, `queued_at`, `started_at`, `finished_at`, `duration_ms`.
- **Constraints and indexes:**
  - a check on `status` values;
  - indexes `(report_id, queued_at desc, id desc)` and `(queued_at desc, id desc)`;
  - the partial unique index `(schedule_id) WHERE status IN ('queued','running')`, which allows at most one active run per schedule.

**`run_queries`:**
- `run_id` (cascades on delete), `seq` (unique per run), `block_id`, `part`;
- `status` (`running` | `ok` | `error` | `cancelled`), `sql`, `params jsonb`;
- `started_at`, `duration_ms`, `row_count`, `truncated`;
- `result jsonb` (null when omitted), `result_omitted`, `error_code`, `error`.

**`run_logs`:**
- `run_id` (cascades on delete), `seq` (unique per run), `at`, `level`, `message`, `block_id`.

**Snapshot labels:** `labels` copies the field and prompt labels used by the run's definition from the pinned model version. Run pages therefore render without the current model, and later label edits don't change history.

### D2. Starting a run (transactional enqueue)

`POST /api/reports/:id/runs`:
1. Validates the answers with `validateAnswer`. A required prompt with neither an answer nor a default gets 400 `prompt_required`.
2. In one `sql.begin` transaction:
   - inserts the run, `queued`, with the definition and revision copied;
   - calls `boss.send("reports.run", { runId }, { db: fromBunSql(tx), singletonKey: runId, retryLimit: 0, expireInSeconds })`;
   - stores the returned `job_id`.

   A failed send rolls back the run, so no orphan is left.
3. Answers 202 with the run.

Duplicate delivery is harmless, because the worker claims a run only from `queued` (D3).

**Reconciliation:** the `reports.runs.reconcile` job runs every minute, and once on startup before workers start.
- It fails runs that are `queued` but whose job is gone or in a terminal state (`interrupted`).
- With a single replica, at startup it also fails runs that are `running` (`interrupted`).

### D3. Executing a run

The worker is `reports.run`, with `localConcurrency: QUACKUI_RUN_CONCURRENCY` (default 2).

**Deadline:** jobs carry `expireInSeconds = QUACKUI_RUN_TIMEOUT_S` (default 3600). The worker combines into one `AbortController`:
- pg-boss's `job.signal` (expiration or shutdown);
- a user-cancel controller registered in an in-process map;
- the run deadline.

**Steps:**
1. **Claim:** `UPDATE … SET status='running', started_at=now() WHERE id=$1 AND status='queued' RETURNING`. If nothing is returned, the run was cancelled or already handled, and the worker exits. The worker registers its controller, then re-reads `cancel_requested_at`, which closes the race between a cancel and registration.
2. **Pin:** the worker loads the model once (`QueryService.load`) and records `model_version` and `labels`. Every query runs with that loaded version through the new `QueryService.prepare(loaded, spec)` → `{ sql, params, run(signal) }`. A failure of readiness (`source_not_ready`, `model_needs_review`) before any query fails the run with that code.
3. **Blocks:** in reading order, `blockQueries(block, definition, model, { answers })`:
   - `incomplete` blocks are logged and skipped;
   - `invalid` blocks count as failed blocks, with the message;
   - `waiting` (a required prompt with no answer, which a later report edit can cause for a schedule) fails the run with `prompt_required`.
4. **Queries:** before each query, a `run_queries` row with status `running` is inserted with its SQL and parameters. Compilation errors record a null SQL. The query runs with `cache: "refresh"`. Its row is then updated with the result or error and the duration. Cancellation is checked between queries and before finishing.
5. **Snapshot budget:** results are written while the run's `stored_bytes` stays within `QUACKUI_RUN_MAX_BYTES` (default 25 MB). Past that, rows are omitted (`result_omitted`, row count kept), a warning is logged, and the block shows "result not kept". The error column is always written.
6. **Final status**, by block (a block fails if any of its queries fails):
   - `cancelled` if cancel was requested;
   - `failed` with `run_timeout` if the deadline or expiry hit;
   - `failed` with `nothing_to_run` if no block was set up;
   - `succeeded` if every run block worked;
   - `failed` if every run block failed;
   - `partial` otherwise.

   The final update is conditional on `status='running'`.

Worker writes for a run that has since been deleted (its report was removed) are ignored.

### D4. Cancellation

`POST /api/runs/:id/cancel`:
- sets `cancel_requested_at` (idempotent);
- a `queued` run becomes `cancelled` at once (conditional update);
- a `running` run's controller is aborted if registered. Either way, the worker sees the durable flag at its next check.

Responses:
- 200 with the run for active runs and for runs already `cancelled`;
- 409 `run_finished` for other finished runs.

Who may cancel: the requester, or an editor or admin.

The current query's result is discarded if the abort wins. Earlier results stay.

### D5. Schedules

**Storage and the cron engine:**
- Schedules live in `report_schedules`; pg-boss is only the cron engine.
- Each enabled schedule is registered with `boss.schedule("reports.scheduled", cron, { scheduleId }, { key: scheduleId, tz, missed: "skip" })`. Turns missed while QuackUI was down are not run or recorded.
- Disabling or deleting a schedule calls `unschedule("reports.scheduled", scheduleId)`.

**Reconciliation:** on startup and every 5 minutes, it reads `getSchedules("reports.scheduled")` (paged). It registers enabled rows that are missing or have a different cron or time zone, and unschedules keys with no enabled row. It only touches that queue, never the housekeeping schedules. A failed pg-boss call after a database write is therefore repaired within 5 minutes.

**Firing:** the `reports.scheduled` handler:
1. Loads the schedule. A missing or disabled schedule is ignored.
2. Inserts a queued run with `trigger_job_id = job.id`, `scheduled_for` and the schedule's answers, and enqueues it (D2), in one transaction. The unique `trigger_job_id` drops duplicate deliveries.
3. If the partial unique index rejects the insert (an active run of the schedule), it records a `skipped` run instead, saying the previous run was still going.

**Validation:**
- The cron must have exactly five fields; `previewSchedule(cron, { tz, count: 3 })` must accept it and gives the preview times as ISO strings.
- The time zone must be accepted by `Intl.DateTimeFormat`.
- **Minimum interval:** the minute field is parsed (lists, ranges, steps, `*`) into its set of minutes. The smallest circular gap between them must be at least 5. The hour, day and month fields only remove occurrences, so they can only widen gaps, and DST changes don't shorten real gaps. This is exact, unlike sampling previews.
- Answers are checked with `validateAnswer`, and required prompts must end up answered or defaulted.

**API:**
- `GET /api/reports/:id/schedules` (all roles)
- `POST /api/reports/:id/schedules`
- `PUT /api/schedules/:id`
- `DELETE /api/schedules/:id`
- `POST /api/schedules/preview`

**Report deletion:** in its transaction, report deletion records the schedule ids and active run ids. After commit, it unschedules the schedules and aborts the runs (reconciliation covers failures).

### D6. Retention

`reports.runs.purge`, hourly and stately, orders each report's finished runs by `(queued_at desc, id desc)`, keeps the first `QUACKUI_RUN_RETENTION` (default 100), and deletes the rest.
- Skipped runs count.
- Queued and running runs are neither counted nor deleted.

### D7. Read API

**`GET /api/runs`** takes `reportId`, `status`, `before` (a `queued_at|id` cursor) and `limit` (default 50, max 200). It returns `{ runs, next }`. Rows are light: no definition or results.

**`GET /api/runs/:id`** returns the run without results:
- the definition, labels and answers;
- the queries' metadata (SQL, parameters, status, durations, rows);
- the logs.

This is what pages poll while a run is active.

**`GET /api/runs/:id/results`** returns `{ queries: [{ seq, blockId, part, result }] }`. It is fetched once the run is finished, or for the blocks finished so far.

All of these go through `handler()` with zod schemas from `packages/shared`.

### D8. Web

**Static rendering:**
- Extract `BlockResultView({ block, parts, labels })` from `BlockBody`. It is a pure render of table, chart or crosstab from per-part `{ state: "ok", result } | { state: "error" | "skipped" | "cancelled" | "pending" | "omitted" }`, with no drill or retry.
- `BlockBody` uses it for live data; run pages use it for snapshots with the stored labels, laid out with `ReportLayoutView`.

**Runs page (`/runs`):**
- A table with report and status filters and "Load more".
- It polls every 2s while a shown run is active.

**Run page (`/runs/:id`):**
- A header with status, Cancel, the trigger, answers, revision, model version and duration.
- The blocks, each with an "SQL" disclosure.
- The log.
- It polls the light endpoint while active, then fetches results.

**Report viewer:**
- **Run now** (it posts the current answers and opens the run) and **History** (`/runs?report=<id>`).
- **Schedules** (`/reports/:id/schedules`): read-only for viewers; add, edit, toggle and delete for editors.
- The schedule dialog has:
  - a name;
  - a frequency preset (hourly, daily, weekdays or weekly at a time, or custom cron), which writes the cron;
  - a time zone (default the browser's);
  - prompt answers;
  - a live next-runs preview.

### D9. Testing seams

- **Run service:** takes a `QueryService`, a clock and a boss handle. Tests drive `execute(runId)` directly, with a stub query runner that can block on barriers to order races (cancel during limiter wait, cancel after the last query, expiry).
- **Jobs harness:** an API-test harness variant starts the jobs (`startJobs`) and stops boss on teardown. Schedule CRUD is asserted against `getSchedules`, and the fire handler is called directly with a fake job.
- **Config forwarding:** `docker-compose.yml` forwards the new `QUACKUI_RUN_*` variables.

## Risks / Trade-offs

- **Storage:** the snapshot budget bounds a run at about 25 MB, so a report's history is at most retention × budget (2.5 GB at defaults; typical runs are far smaller). Both are configurable.
- **Capacity:** runs compete with live viewers for query slots. Run concurrency defaults to 2.
- **Single replica:** the interrupted-run sweep and the in-process abort map assume one API instance.
- **Cron precision:** pg-boss cron passes run about every 30s, so runs start within about a minute of their time, plus queueing; the UI says "around".

## Migration Plan

`0006_runs.sql` is additive. Reconciliation runs after migrations. Rolling back means dropping the four tables and unscheduling `reports.scheduled`.
