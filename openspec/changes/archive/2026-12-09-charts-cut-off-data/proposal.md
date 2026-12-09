# Proposal

## Why

A chart's Max rows is a plain `LIMIT` on its query, so a "top 15 cities" chart drops every other city, adds up to less than the total and shows a "Data incomplete" warning (issue #151). Unlike a table, a chart's marks are the whole answer: a cut-off chart is wrong, and a warning does not fix it. The same happens silently at the 100-category and 12-series display caps.

## What Changes

- The query engine gains **folding**: a query can keep the first N values of a dimension (in its sort order) and aggregate every other value's data into one "Other" row, computed from the underlying rows so sums, averages and distinct counts stay correct. The result says which rows are "Other" and how many values each one stands for.
- Category charts (column, bar, line, area, stacked, pictorial bar, mixed, pie, doughnut, funnel, range bar) fold their category: Max rows now means **Max categories**, and the categories past it, or past the 100-category cap when no Max rows is set, are drawn as one "Other" category. Series past the 12-series cap fold into one "Other" series. The chart still adds up to the total.
- **BREAKING (behaviour)**: charts without a single category (scatter, effect scatter, bubble, heatmap, calendar heatmap, radar, parallel, tree, treemap, sunburst, graph, Sankey, chord, map, geographic lines) no longer offer Max rows. A saved Max rows on them is ignored.
- A chart never draws a result cut by the server's row cap. Instead of a partial plot with a "Data incomplete" warning, it shows a "too much data to draw this chart" message that asks for filters (boxplot, candlestick and theme river included). The "Data incomplete" warning never appears on a chart.
- "Other" marks are drawn last in a neutral colour, named with the count they combine, and are not drillable: drill, drill-through and cross-filter skip them. Share links and embeds draw them the same way.
- Schedule alerts skip "Other" rows and treat a chart with "Other" as incomplete, as a Max rows cut was before.
- Chart exports write the same rows the chart draws, with "Other" in the folded field's cells.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: new folding option on query specs, its validation, result metadata and caching.
- `reports`: chart display limits, Max rows semantics for category charts, removal of Max rows from other chart templates, behaviour when the server cuts a chart's result, "Other" marks not drillable.
- `report-export`: chart exports carry "Other" rows; the hidden-categories scenario changes.
- `report-alerts`: "Other" rows are not checked and make a chart's result incomplete.
- `report-delivery`: delivered chart rows keep "Other" rows and folding is not incomplete data.

## Impact

- `packages/shared` (query spec and result schemas), `packages/query` (planning and SQL for folds), `apps/api/src/query` (result shaping, validation).
- `packages/report` (`queries.ts` chart specs, `chart.ts` shaping, truncation helpers), `apps/web` chart rendering, `BlockView` warnings, Properties and picker Max rows controls, drill handling.
- `packages/export` chart export rows; print/PDF rendering through the same chart code.
- Share link results (`packages/shared/src/share.ts`, `apps/api/src/share/view.ts`), section splitting, alerts, Turn into and browser commands (`blocks.setProperties`).
- Saved reports are unchanged on disk; stored run snapshots keep rendering (results without fold metadata draw as before).
