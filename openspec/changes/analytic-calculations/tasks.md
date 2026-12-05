# Tasks

## 1. Formula language

- [x] 1.1 Add the `analytic` `Expr` node and the five functions to `packages/formula` (`check.ts`, `FUNCTION_NAMES`): measure-only, number `value`, direct dimension reference argument (model dimension or dimension calculation), optional `[Within]` for `rank`/`percent_of_total`, `year_ago` needs date or number, no nesting, not inside aggregates or `row()`; errors carry position; add `Analysis.analytic` so nesting through referenced calculations is caught; handle the node in every `Expr` switch. Verify: new cases in `packages/formula/test` for accepted forms and every rejection in the spec's "Analytic arguments" scenarios.
- [x] 1.2 Export a helper that lists an analysis' analytic dimension ids (used by query and report). Verify: unit test.

## 2. Query engine

- [x] 2.1 Resolve analytic outputs in `packages/query/src/spec.ts`: refuse measure filters on calculations containing analytic nodes (directly or through another calculation) with `invalid_query` naming them; walk the new node in the missing-column check. Verify: tests "Filter on an analytic calculation" (direct and indirect), detail refusal, missing column inside an analytic value.
- [x] 2.2 Render the analytic layer in `packages/query/src/sql.ts` (inner helper columns, measure filters inside, outer window select listing outputs explicitly, below the partition cut and limit; NULL for dims not in the query; DOUBLE cast for number along; NULL-along wrapper). Verify: SQL tests running against DuckDB fixtures in `packages/query/test` covering every scenario in "Analytic functions", "Empty values", "over the query's result" (top N, measure filter, missing dim, sort), sections (partitioned query) and year ago for date, timestamp, number and unsigned-integer dims including Feb 29, empty along values, masked along dimension, and that no helper column reaches the result.
- [x] 2.3 Totals behaviour: query tests at the coarser grain (row totals, column totals, grand total) matching the "Analytic functions in totals" scenarios.
- [x] 2.4 API integration test in `apps/api` running a query with an analytic report calculation end to end. Verify: `scripts/test.sh bun test --cwd apps/api`.

## 3. Reports and builder

- [x] 3.1 In `packages/report`, list analytic dimensions a block lacks (table, chart, crosstab, KPI; the tab's section field counts as present) and surface them as builder notes naming the calculation and dimension. Verify: unit tests in `packages/report/test`.
- [x] 3.2 Show the notes in the web builder and add the functions to `apps/web/src/browser/report-help.ts`; the calculation editor list picks them up from `FUNCTION_NAMES`. Verify: typecheck and a web unit test where one exists for block notes.

## 4. Integration

- [x] 4.1 E2E: a report table with running total, rank and percent of total calculations shows the expected values; capture screenshots. Verify: `scripts/e2e.sh`.
- [x] 4.2 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` all pass.

## Workflow follow-up

- Archive the change after merge (`/openspec-archive-change`).
