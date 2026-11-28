# Proposal

## Why

Reports can be viewed live, but nothing records what a report showed and when. Teams need to refresh reports on a timetable and look back at earlier results. From the original brief: "I want 'runs', history, logs, etc." in Postgres, with pg-boss as the run queue. The Runs section in the navigation is still a "coming soon" page.

## What Changes

- **Runs.** A run executes every set-up block of a report against fresh data (bypassing the result cache), with the report's prompts answered. It records:
  - who or what started it, the report revision and model version, and the answers;
  - status: queued, running, succeeded, partial, failed, cancelled or skipped;
  - start and finish times and duration;
  - per query: the SQL and parameters executed, duration, row count, the result snapshot or the error;
  - a log of what happened.
- **Manual runs.** Any signed-in user can choose **Run now** in the report viewer, using the prompt answers on screen. Runs go through a pg-boss queue with bounded concurrency. Queued and running runs can be cancelled.
- **Schedules.** Editors and admins give a report one or more schedules:
  - a name, a cron expression (with presets) and a time zone;
  - prompt answers, enabled or disabled, and a preview of the next run times.
  - Schedules are stored in Postgres and registered as keyed pg-boss cron schedules, reconciled on startup.
  - A schedule whose previous run is still going skips that turn.
- **History.** The Runs page lists runs newest first, filterable by report and status, and refreshes while runs are active. A run page shows each block's snapshot (table, chart or crosstab, as the viewer draws it), its SQL and timings, and the log. The report viewer links to the report's history.
- **Retention.** The newest 100 runs per report are kept and older ones are purged hourly. Deleting a report deletes its runs and schedules. Runs interrupted by an API restart are marked failed.

## Capabilities

### New Capabilities

- `report-runs`: running reports on demand and on schedules, run history with result snapshots, SQL, timings and logs, and the Runs screens.

### Modified Capabilities

None. The app-shell navigation requirement already lists Runs and only asks unbuilt sections for an empty state.

## Impact

- **Database:** migration `0006_runs.sql` adds `report_runs`, `run_queries`, `run_logs` and `report_schedules`.
- **API:**
  - `apps/api/src/runs/` (service, worker and routes) and new queues in `jobs.ts`;
  - `QueryService.prepare` runs a query on a pinned model version and exposes its SQL before execution;
  - report deletion also unschedules.
- **Shared:** run and schedule schemas in `packages/shared`.
- **Web:**
  - Runs list and run detail pages replace the coming-soon page;
  - Run now, History and Schedules in the report viewer;
  - a static block renderer shared by the viewer and run snapshots.
- **Config:** `QUACKUI_RUN_CONCURRENCY` (default 2), `QUACKUI_RUN_RETENTION` (default 100), `QUACKUI_RUN_TIMEOUT_S` (default 3600) and `QUACKUI_RUN_MAX_BYTES` (default 25 MB), forwarded by Compose.
- **Docs and tests:** README Runs section, smoke covers a manual run, and e2e covers Run now, history and a schedule.
