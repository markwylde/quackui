# Tasks

## 1. Runs service

- [x] 1.1 Register a run in `active` before claiming it, skip an id already registered, and always remove the entry; verify with tests for a duplicate execution, a failed claim, a claim that commits but reports an error, and a reconcile that happens after the claim committed but before it returned
- [x] 1.2 Extract a helper that ends a left-behind run (status or cancel, capped duration, queries, log, `afterRun`, in one transaction) and use it at startup; verify the existing startup reconcile tests still pass, that a requested cancel wins, and that a run older than 25 days ends
- [x] 1.3 End running runs not in `active` after 30 seconds in the periodic reconcile; verify with tests that force both final writes to fail, that a run being executed is untouched, that a fresh run is untouched, that queries and the log are ended, that a second reconcile changes nothing, and that one run failing to end doesn't stop others and is retried
- [x] 1.4 Reword the startup and periodic reconcile log lines in `jobs.ts` so they cover cancelled and left-behind runs; verify by reading the diff

## 2. Schedules and deliveries

- [x] 2.1 Test that a schedule's turn is skipped while a run is left behind and starts after reconcile; verify in `runs.test.ts`
- [x] 2.2 Test that a left-behind scheduled run queues its failure notice once, and a cancelled one none; verify in `deliveries.test.ts`

## 3. Integration checks

- [x] 3.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify they pass

## Workflow follow-up

- Archive the change after the pull request is merged.
