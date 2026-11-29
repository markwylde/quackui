# Proposal

## Why

If the database is unavailable while a run's final status is written, the fallback write can fail too. The run then stays `running` until the API restarts, because the periodic reconcile only repairs queued runs. Meanwhile every turn of its schedule is recorded as `skipped` (`previous_run_active`) (issue #36).

## What Changes

- The periodic reconcile also ends runs marked `running` that nothing is executing any more, as `failed` with `interrupted`, so their schedule's next turn runs.
- A run ended this way that had a cancel requested becomes `cancelled`, as it would have if its result had been recorded. The same now applies at startup.
- Its unfinished queries are ended too, its log says why, and its schedule's failure notices are sent as for any interrupted run.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `report-runs`: runs that lost their executor are ended without waiting for a restart.

## Impact

`apps/api/src/runs/service.ts` (claiming and reconcile) and the reconcile log lines in `apps/api/src/jobs.ts`. No migration, API shape, setting or UI change.
