# Design

## Context

Measure calculations (`packages/formula`) expand to an `Expr` over aggregate leaves. The query engine (`packages/query`) computes leaves in per-fact passes, merges them on the requested dimensions, applies each calculation's expression per merged row, then measure filters (`WHERE` on the merged row set), then sort and limit. Sections run as one partitioned query (`partition`), with a per-partition limit applied by `row_number()`. Crosstab totals are separate query specs at a coarser grain (`packages/report/src/queries.ts`). So every place the issue names (sections, top N, totals) already funnels through one SQL statement per result: the natural home for "values from other rows" is a window layer in that statement.

## Goals / Non-Goals

**Goals:** running total, rank, percent of total, previous period and year on year; composable with formulas; defined behaviour with measure filters, sort, top N, sections and totals; works for model and report calculations, every data block type, exports and runs (they all read query results).

**Non-Goals:** filtering on analytic values (top N covers "rank ≤ N"); moving averages and other window frames; picking a sort order other than the dimension's own for running totals; a separate "show values as" UI.

## Decisions

### D1. Formula functions, not a block setting
Analytic calculations are functions in the existing formula language (`running_total`, `rank`, `percent_of_total`, `previous`, `year_ago`) rather than a per-block "show as" option. They then compose (`[Net] / year_ago([Net], [Month]) - 1`), reuse the calculation editor, storage, identity, limits, masking and cache keys, and need no schema or migration. Alternative considered: a new `analytics` array in the query spec referenced by id; rejected as a second, less expressive calculation system.

### D2. Dimension arguments name the axis
`[Along]` (running total, previous, year ago) and the optional `[Within]` (rank, percent of total) are bracketed dimension references, written directly. Partitioning for along-functions is "every other dimension of the query", matching how people read a crosstab (running total along Year, per Category). The function doesn't need to know the block; the query does. A dimension not in the query gives `NULL` rather than an error so crosstab totals (which drop dimensions) keep working; the report builder flags the misconfiguration instead (D7).

### D3. New `Expr` node
`{ t: "analytic"; fn; arg: Expr; dim: string | null; dimKind: Kind | null }`. The checker walks `arg` in measure context with a flag that forbids further analytic calls; requires `arg` to be a number; resolves the dimension reference via `env.dimension` or a dimension calculation; rejects use in dimension context, inside aggregates/`row()`, and `year_ago` on dimensions that aren't date or number. The node counts as one operation for limits. Calculations referencing a calculation that contains an analytic function expand inline as today; `Analysis` gains `analytic: boolean` (set when the expanded expression holds an analytic node) so a referenced calculation inside an analytic value is rejected as nesting, and the query engine can refuse measure filters on it. Every `switch` over `Expr` (formula checker, `exprSql`/`exprKind` in `sql.ts`, the missing-column walker in `spec.ts`) handles the new node.

### D4. SQL: an analytic layer over the filtered rows
`render()` today builds `SELECT ... FROM r WHERE <measure filters>` then sorts/limits. When any output contains an analytic node:

1. The inner select emits dims `c0..`, every non-analytic output as `cN`, and, for analytic outputs, helper columns: each leaf the expression uses (`x<k>`) and each analytic argument (`h<j>`, the argument expression over pass columns).
2. Measure filters apply in the inner `WHERE` (filters on analytic outputs are refused at resolve time, D6).
3. An outer `SELECT` lists `c0..cN` explicitly (never `*`, so helpers never reach the result) and computes analytic outputs: leaves map to `x<k>`, analytic nodes to window expressions over `h<j>`. The partition cut selects the output count, not the inner select's width.

Windows (partition `P` = the section column when partitioned, plus):
- `running_total`: `P` + other dims; `sum(h) OVER (PARTITION BY … ORDER BY along ASC ROWS UNBOUNDED PRECEDING)`, `NULL` when `along IS NULL`.
- `previous`: same partition; `lag(h) OVER (… ORDER BY along ASC)`, `NULL` when along is null. Nulls sort last so they never become a predecessor.
- `year_ago`: same partition; `max(h) OVER (… ORDER BY along RANGE BETWEEN <one year> PRECEDING AND <one year> PRECEDING)` with `INTERVAL 1 YEAR` for dates (DuckDB clamps Feb 29 to Feb 28) and `1` for numbers. Along+other dims are unique per row, so the frame holds at most one row.
- `rank`: `P` + within; `CASE WHEN h IS NULL THEN NULL ELSE rank() OVER (PARTITION BY …, (h IS NULL) ORDER BY h DESC) END`.
- `percent_of_total`: `P` + within; `h / NULLIF(sum(h) OVER (PARTITION BY …), 0)`.

The analytic layer sits below the per-partition `row_number()` cut and the final `LIMIT`, so top N never changes the values (spec: "before the query's limit"). Sort may reference analytic outputs since they are ordinary `cN` columns in the outer layer. Windows order by the typed dimension column `c<i>` (dimensions are never rendered to text in SQL). Number along columns are cast to DOUBLE inside the window, because DuckDB's RANGE offset overflows on unsigned integer types. Every along-function is wrapped in `CASE WHEN along IS NULL THEN NULL`, because NULL along values are peers in a RANGE frame.

### D5. Totals and sections come for free
Totals are separate specs at a coarser grain, so their analytic functions compute over total rows; dropped dims give `NULL` (D2). Sections are a partition column added to every window's `PARTITION BY`.

### D6. Refusals
- Measure filter on an output whose expression contains an analytic node: 400 `invalid_query` (`filter_field`), naming the calculation.
- Detail queries already refuse aggregate calculations; no change beyond a test.
- Masked outputs stay masked (existing path), and row security applies in the passes, before the windows.

### D7. Builder feedback
`packages/report` gains a helper listing, for a block's measures, analytic `[Along]`/`[Within]` dimension ids absent from the block's detail dimensions (table dimension columns, chart category+series, crosstab rows+columns, KPI none). The tab's section field counts as present. A KPI has no dimensions, so any along/within dimension is reported. Each becomes a block note in the builder ("Running total needs Year in this block"); the block still queries. The web calculation editor picks the functions up from `FUNCTION_NAMES`; report help text lists them.

## Risks / Trade-offs

- `previous` skips gaps (the "previous present row"), unlike `year_ago`, which matches by value. Documented in the spec; a strict previous-period would need knowing the dimension's grain, which the model doesn't record.
- `year_ago` on a number dimension assumes it is a year number. Acceptable: it is the common shape (Year + Month numbers), and the function name says so.
- Filters on the along dimension limit what `year_ago`, `previous` and running totals see (a report filtered to 2026 has empty `year_ago`). A look-back that widens the filter and trims afterwards, as KPI comparisons do, is a possible follow-up; out of scope here.
- Partitioning by every other dimension means related dimensions (Year with Order month) split the comparison. Documented with a scenario; hierarchy-aware partitioning is a possible follow-up.
- No default percent format for `percent_of_total`; authors set the column format, as for any calculation.
- Windows add work over the merged result only (not base rows), bounded by the result size before the row cap; cheap compared with the passes.
