# Tasks

## 1. Retention

- [x] 1.1 Rank finished runs per report, trigger and schedule in `RunService.purge`; verify by exact run ids with integration tests on their own reports in `apps/api/test/runs.test.ts` that newer manual runs delete no scheduled run, that a frequent schedule deletes none of another's, that skipped turns count, that a disabled schedule keeps its own limit, that the runs of schedules deleted through the API share one limit apart from manual runs, that a run with a pending delivery stays until it ends (existing test in `deliveries.test.ts`), that another report's runs don't count, and that queued and running runs stay
- [x] 1.2 Describe the limit in `.env.example`; verify the comment matches the spec

## 2. Integration

- [x] 2.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass
