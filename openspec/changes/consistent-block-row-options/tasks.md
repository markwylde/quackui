# Tasks

## 1. Schema and shaping

- [x] 1.1 In `packages/shared/src/reports.ts`, add `limit` to `CrosstabBlockSchema` and `pageSize` (`"all"` or 10–1,000) to table and crosstab schemas, plus `DEFAULT_PAGE_SIZE` and a `rowsPerPage(block)` helper; verify with schema tests in `packages/shared` (absent → 250, `"all"` → unpaged, 5 and 1,001 rejected, crosstab `limit` 0 and 10,001 rejected)
- [x] 1.2 In `packages/report/src/pivot.ts`, cut row keys to the block's `limit` and expose `totalRows` and `rowsCut` on the grid; verify with pivot tests (limit below, equal to and above the row count; row totals still match the kept rows; column totals and grand total unchanged)
- [x] 1.3 In `packages/report/src/turn.ts`, carry `limit` to crosstab targets and `pageSize` between table and crosstab, and stop reporting top N as dropped for crosstabs; verify with turn tests (table → crosstab keeps both and drops nothing; chart with series → crosstab; crosstab → table)

## 2. Views

- [x] 2.1 Make `TableView` and `CrosstabView` page by the block's `rowsPerPage` instead of `TABLE_PAGE_SIZE` (no pager when Off or when rows fit); verify with component tests for a chosen size, Off, and a block with no setting paging at 250
- [x] 2.2 In `BlockView`, show "Showing the first N of M rows" for a cut crosstab, adding "totals cover all rows" when it has column totals or a grand total; verify with component tests for cut with totals, cut without totals, and not cut

## 3. Editing

- [x] 3.1 In `Properties.tsx`, offer Max rows for crosstabs and a Rows per page select (Off, 10, 25, 50, 100, 250, 500, 1000; 250 clears the field; a non-preset saved size is listed) for tables and crosstabs; verify with `reports.test.tsx` cases that set each option on a table and on a crosstab and check the draft and one undo step each
- [x] 3.2 Accept `pageSize`, and `limit` on crosstabs, in the `blocks.setProperties` browser command and update its help text; verify the command coverage test and the browser-command e2e spec still pass
- [x] 3.3 Extend `e2e/tests/using-reports.spec.ts`: set a crosstab's Max rows and a table's Rows per page in Editing, and check the cut rows, the totals note and that paging Off shows no page controls; verify with `scripts/e2e.sh`

## 4. Integration

- [x] 4.1 Run `scripts/bun.sh run typecheck`, `scripts/bun.sh run lint` and `scripts/test.sh`, and verify all pass
- [x] 4.2 Run `openspec validate consistent-block-row-options --strict` and verify it passes

## Workflow follow-up

- Archive the change once it is reviewed and merged.
