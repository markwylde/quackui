# Tasks

## 1. Contract and storage

- [x] 1.1 Shared schemas in `packages/shared/src/runs.ts`: `RunStatus`, `RunSummary`, `RunDetail` (definition, queries, logs), `StartRunBody`, `Schedule`, `ScheduleBody`, `SchedulePreviewBody`/`Response`, `RunsQuery`. Export them, with unit tests for parsing.
- [x] 1.2 Migration `0006_runs.sql`: `report_schedules`, `report_runs`, `run_queries` and `run_logs` (D1), with cascades and indexes.
- [x] 1.3 Config: `QUACKUI_RUN_CONCURRENCY` (2), `QUACKUI_RUN_RETENTION` (100), `QUACKUI_RUN_TIMEOUT_S` (3600) and `QUACKUI_RUN_MAX_BYTES` (25 MB). Forward them in `docker-compose.yml` and document them in `.env.example`/README.
- [x] 1.4 `QueryService.prepare(loaded, spec)` → `{ sql, params, run(signal) }` on a pinned loaded model (D3), with tests.

## 2. Runs in the API

- [x] 2.1 `apps/api/src/runs/service.ts`:
  - `startRun`: validates answers (400 `prompt_required`), then a transactional insert and send (D2);
  - `execute(runId)` (D3): claim, pin, block outcomes, query rows inserted before and updated after, snapshot budget, combined abort, final status;
  - `cancel` (D4);
  - `reconcile`: interrupted and orphaned runs;
  - `purge` (D6).
- [x] 2.2 Queues in `jobs.ts`:
  - `reports.run` (`retryLimit` 0, `expireInSeconds`, local concurrency);
  - `reports.scheduled`;
  - `reports.runs.reconcile` (every minute);
  - `reports.schedules.reconcile` (every 5 minutes);
  - hourly `reports.runs.purge`.

  Reconciliation runs before the workers start.
- [x] 2.3 Schedules (D5):
  - validation: five-field cron via `previewSchedule`, time zone, exact minute-gap rule, answers;
  - CRUD that calls `schedule`/`unschedule` with `missed: "skip"`;
  - queue-scoped, paged reconciliation;
  - the fire handler, deduped by `trigger_job_id`, with overlap skip via the partial unique index;
  - report deletion unschedules and aborts active runs.
- [x] 2.4 Routes through `handler()`:
  - `POST /api/reports/:id/runs`, `GET /api/runs`, `GET /api/runs/:id` (light), `GET /api/runs/:id/results`, `POST /api/runs/:id/cancel`;
  - schedule CRUD and preview;
  - role checks (viewers read and run; editors/admins manage schedules; cancel by requester or editor).
- [x] 2.5 Integration tests (real Postgres, with a jobs-enabled harness and controllable stub runner, D9):
  - a manual run succeeds with queries, results, SQL and logs;
  - `prompt_required`;
  - `partial` when one block fails;
  - `failed` on `model_needs_review`;
  - `nothing_to_run`, `run_timeout`, and invalid blocks counted as failed;
  - one pinned model version across a model save mid-run;
  - the snapshot budget;
  - cancel queued, running, during limiter wait and after the last query; idempotent cancel; 409 `run_finished`;
  - a send failure rolls back the run;
  - orphan and interrupted reconciliation;
  - schedule validation (cron, time zone, the minute-gap counterexample, answers);
  - CRUD reflected in `boss.getSchedules` without touching housekeeping schedules;
  - reconciliation repairing a missing registration;
  - fire handler, duplicate delivery and overlap skip;
  - retention purge;
  - report delete cascades and unschedules;
  - roles;
  - list filters and cursor.

## 3. Web

- [x] 3.1 Extract `BlockResultView` from `BlockBody`: a pure render from per-part states and labels, with no drill or retry. `BlockBody` uses it.
- [x] 3.2 Runs page `/runs`: filters, paging, polling while active; this replaces the coming-soon page.
- [x] 3.3 Run page `/runs/:id`:
  - header and cancel;
  - snapshot blocks via `ReportLayoutView` + `BlockResultView`, with the stored labels;
  - per-block SQL disclosure and the log;
  - polling of the light endpoint, then fetching the results.
- [x] 3.4 Report viewer: Run now (current answers), History, and Schedules (read-only for viewers).
- [x] 3.5 Schedules page `/reports/:id/schedules`: list, enable toggle, add/edit dialog (frequency presets → cron, time zone, prompt answers, live next-runs preview), delete with confirm.
- [x] 3.6 Web tests: runs list filters and polling; run page snapshot, SQL and log; Run now navigation; schedule dialog presets, preview and validation errors; viewer role sees no schedule actions.

## 4. Docs and end-to-end

- [x] 4.1 README "Runs and schedules" section; AGENTS layout line if needed.
- [x] 4.2 Smoke: start a manual run and poll until it succeeds.
- [x] 4.3 E2E:
  - a viewer runs the prompted report and sees the run page with data and SQL;
  - Runs lists it;
  - an editor adds a daily schedule and sees its next run times.
- [x] 4.4 Full `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`, lint and typecheck.
