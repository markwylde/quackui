# Design

## Context

A chart block becomes one query spec in `packages/report/src/queries.ts`; its Max rows (`block.limit`) is passed as the spec's `limit`, which `packages/query/src/sql.ts` renders as `LIMIT n+1` and the API turns into `truncated`. `chartData` (`packages/report/src/chart.ts`) then caps categories at 100 and series at 12, and `BlockView` shows "Data incomplete" whenever the main result is truncated. Category template charts go through `chartData` too (`apps/web/.../charts/cartesianTemplates.ts`); the other templates read rows directly.

The engine compiles one SQL statement per spec: one aggregation CTE per pass (`p0..pn`, multi-pass for fan-out safety), joined on the dimensions, then measure filters, then an optional analytic-window layer, then order and limit. Every caller (report view, runs, exports, share links, PDF renderer) runs specs through the same API service, and run snapshots store the `QueryResult` JSON.

## Goals / Non-Goals

**Goals:**
- Correct "Other" values for every aggregation (sum, count, distinct count, average, min/max, semi-additive), with sections, row security, column masking and calculations working as they do now.
- One mechanism every caller gets for free: no client-side dependent queries.

**Non-Goals:**
- Folding for non-category templates (heatmap axes, radar entities, map regions): they lose Max rows instead (decided with the issue author).
- Changing the 2,000-record and generated-item rendering budgets of other templates.
- A separate ranking measure for the first N (for example "top series by total"): the chart's own sort decides.

## Decisions

### D1. Fold in the query engine, in SQL
`QuerySpec.folds?: { field, count }[]` (1–2 entries, count 1–1,000, checked by zod → `bad_request`). Semantic checks (dimension, not the partition, not twice, no limit, no detail) live in `resolve()`/`plan()` and return `invalid_query` problems. `normalise()` currently folds an absent limit into the row cap; it keeps a flag for "caller set a limit" so the fold-with-limit check works without changing cache keys of unfolded queries. Alternatives considered:
- *Two queries from the block (top N, then the rest with a `not_in` filter)*: needs a dependent second round trip in every caller (view, runs, exports, share, renderer), can't express "everything except these values, plus empties" for timestamps cast to dates, hits the 1,000-value filter cap, and can't do per-section top N in one filter.
- *Summing the remaining rows in the browser*: wrong for distinct counts, averages and semi-additive measures, and still needs every row past the cap.

### D2. SQL shape
1. Render the existing pipeline (passes, join, measure filters and the analytic layer) without a limit as CTE `fullrows` (not `full`, a keyword), numbered by `row_number() OVER (<the query's order>)`.
2. Per fold k: `top_k` = the folded column's values (and the partition value) with the smallest first row number, ranked per partition, kept while rank ≤ count; `left_k` = per partition, how many distinct values are not kept.
3. Folded passes `f0..fn`: the same pass SQL with the folded dimension's expression replaced by `CASE WHEN <kept> THEN expr END` and an extra group key `o_k = NOT <kept>`. `<kept>` is a `LEFT JOIN top_k` (after the pass's own joins, so aliases are in scope) on `IS NOT DISTINCT FROM` the unfolded expression and the partition expression, tested as `top_k.<marker> IS NOT NULL`: hash-joinable, no correlated subquery. The `dimensionsOnly`, detail and semi-additive branches of `renderPass` get the same keys (semi-additive windows partition by the folded keys, so "Other" reads the latest date over its combined rows). When the spec has measure filters, each pass also semi-joins (`EXISTS` with `IS NOT DISTINCT FROM`, on the unfolded dimension expressions) to `fullrows`, before any semi-additive window, so filtered-out rows join neither the first N nor "Other". Dimension filters and row security stay as they are.
4. Assemble the final rows from the folded passes as today, joining on dimensions plus `o_k` (the multi-pass key union becomes `fk`, since `k` is taken), then the analytic layer with every window also partitioned by the `o_k` flags, without re-applying measure filters. Order by partition, `o_0`, the query's order, then `o_1`. Trailing columns `CASE WHEN o_k THEN left_k END` carry the per-row combined count; `left_k` is `LEFT JOIN`ed so an empty one never removes rows.

Analytic calculations over a folded dimension: rank and percent of total treat "Other" as a value (it can rank 1); running total, previous and year ago are empty on "Other" because its folded value is empty. Accepted and specified.

Ranking by first appearance in the sorted result means "top N by the chart's sort": count descending gives the largest categories; category ascending gives the first N alphabetically/chronologically.

### D3. Result shape
The service strips the trailing fold columns and returns `QueryResult.folds?: { field: string; rows: { row: number; values: number }[] }[]` (0-based `row`; present whenever the spec folds, even with no "Other" rows). `values` is the count of distinct values of that field folded within the partition, identical on every "Other" row of the partition. The folded column is null on those rows; consumers must check `folds`, never null, to recognise "Other". A small helper in `packages/report` (`otherRows(result)`, `isOther(result, row, field)`) is the only way code reads it, and `splitResult()` (sections) and export `bySection()` remap the indexes when they split or reorder rows. Share links carry `folds` (`ShareResultSchema`, `shareResult()`). The schema field is optional, so cached results, stored runs and share snapshots without it parse and draw as before. The spec is hashed after normalisation, so folds join the cache key once normalisation keeps them (verified by test).

### D4. Chart specs
In `queries.ts`, a category chart (a legacy type, or a template with a `category` role other than boxplot/candlestick) gets no `limit` and `folds: [{ field: category, count: min(limit ?? 100, 100) }]`, plus `{ field: series/split, count: 12 }` when it has one. A split still disables Max categories (existing rule), so split charts fold the category at 100. A fold on the tab's section field is skipped (each section then has one value of it). Other templates get no limit at all.

`CHART_TEMPLATES[...].maxRows` becomes false for non-category templates, so Properties and the picker hide Max rows; Properties labels it "Max categories" (1–100). `chartRoleProblems` keeps rejecting a limit on templates that never had one (gauge, boxplot, candlestick, theme river) and on split charts, but tolerates it on the newly limitless templates so saved reports still save and run. `turnInto` caps the limit at 100 for category charts and drops it (reported) for other templates. `blocks.setProperties` in browser commands applies the same rules.

### D5. Drawing "Other"
`chartData` keys rows by a fold-aware key (an "Other" sentinel instead of `JSON.stringify(null)`), labels the mark "Other", puts it last, and reports `other: { categories?: number; series?: number }` for the note and text equivalent. The display caps apply to named values only (100 categories, 12 series) and always keep "Other". Categories and series carry `other: true`; a mark is non-interactive when its category or series is "Other", in `Chart.tsx`, `TemplateChart.tsx` (tooltips, data view `TableView`, keyboard buttons, `modelDatasetRow`) and `BlockView` cross-filter. `legacyOptions.ts`, `Chart.tsx` palette slots, pie ids and option-override item ids use the same key, and "Other" gets a neutral palette colour instead of wrapping to slot 1. `rangeTemplate` (range bar) handles "Other" rows instead of dropping them as missing bounds, and `ChartPicker` describes range bar's category limit. Pie negative-slice handling applies to "Other" unchanged.

### D6. Cut results
A folded chart's spec has no limit, so a `truncated` result that carries `folds` is always a server cut. Results without `folds` (stored runs and caches from before this change, non-category charts) keep today's test: truncated and the row count differs from the block's limit. That keeps old top-N runs drawing; a non-category chart whose saved limit happens to equal the server row cap is the one ambiguous case and is drawn. `BlockView` shows "Too much data to draw this chart. Add filters to narrow it." in place of the plot and never the "Data incomplete" banner for charts; sectioned charts use `sectionCut`: rows come back in section order, so only the section of the last returned row, and sections with no rows, may have been cut; the others draw. The complete-data templates (boxplot, candlestick, theme river) use the same message for server cuts and keep their current notice for budget overruns.

### D7. Alerts
`returnedRows` is unchanged. `alertRows` drops "Other" rows and reports the result incomplete when any exist, so a match on a named category is true and no match is `not_evaluated`. Deliveries use `deliveryRows`, which keeps "Other" rows labelled "Other" and does not count folding as incomplete.

### D8. Exports
`packages/export` writes "Other" into the folded field's cell for rows listed in `folds` (CSV text, XLSX text cell). The PDF draws the chart through the same web code.

## Risks / Trade-offs

- [Folded charts run the aggregation twice] → Only charts fold; the result is cached like any other; DuckDB evaluates the CTEs in one statement.
- [Two aggregations in one statement roughly double scan and hash memory on high-cardinality folds, so folded charts hit `QUACKUI_QUERY_MEMORY_MB` sooner] → The existing `query_out_of_memory` problem is shown; folding only runs for charts.
- [A line over 365 days ends with an "Other" point] → Accepted by the issue author; Max categories makes it explicit.
- [Saved Max rows on scatter and similar charts is ignored, so a big scatter may now hit the row cap] → It then says there is too much data and asks for filters instead of drawing a partial plot.
- [Consumers that treat a null category as "(empty)"] → All chart, export and interaction paths go through the fold-aware key; tests cover an "(empty)" category beside "Other".

## Migration Plan

No data migration. Saved reports keep `limit`; its meaning changes for category charts and it is ignored on other templates. Rollback is a revert: older code ignores `folds` on cached or stored results.
