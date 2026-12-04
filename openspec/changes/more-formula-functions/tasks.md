# Tasks

## 1. Formula checking

- [x] 1.1 Add `date_trunc`, `date_add`, `weekday`, `iso_week`, `iso_year`, `replace`, `left`, `right` to the allow-list and type rules in `packages/formula/src/check.ts`, with literal unit and count checks; verify with new cases in `packages/formula/test/formula.test.ts` (result kinds, bad units, non-literal units, bad literal counts, arity)

## 2. SQL rendering

- [x] 2.1 Clamp `substring` start/length before the BIGINT cast and verify a huge runtime count no longer fails the query
- [x] 2.2 Render the new functions in `packages/query/src/sql.ts` (`exprSql`, `FN_KIND`) with unit keywords from an allow-list and runtime count guards; verify with a DuckDB-backed test in `packages/query/test/calculations.test.ts` covering every spec scenario (period starts, week across a year boundary, month-end clamping, weeks/quarters, weekday/ISO week at a year boundary, replace/left/right, empty values, runtime fractional/huge counts that must not fail the query, and the compiled params containing no unit text)

## 3. Help and docs

- [x] 3.1 List the new functions in `apps/web/src/browser/report-help.ts` and `packages/formula/README.md`; verify the editor's function list (from `FUNCTION_NAMES`) includes them via an existing or new web unit test

## 4. Checks

- [x] 4.1 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` pass; `openspec validate more-formula-functions --strict` passes

## Workflow follow-up

- Archive the change after the PR is merged.
