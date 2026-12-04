# Tasks

## 1. Shared contracts

- [ ] 1.1 Add `detail: { measure }` to `QuerySpecSchema` in `packages/shared/src/query.ts`
- [ ] 1.2 Add `DrillThroughSchema`, `DEFAULT_DRILL_THROUGH_LIMIT` and optional `drillThrough` on table, chart, crosstab and KPI block schemas in `packages/shared/src/reports.ts`
- [ ] 1.3 Add the `drillThrough` write feature and detect it in `writeFeaturesUsed`
- [ ] 1.4 Unit tests: schema accepts/refuses settings, write feature detection, detail spec schema

## 2. Query engine

- [ ] 2.1 `normalise()` sets `detail` only when present (cache key unchanged for other queries)
- [ ] 2.2 `plan()` detail branch: validity problems (incl. row counts, `~agg`, aggregated dims), shared pass-root helper (dimension measures), reachability, row filter and refusal, semi-additive latest rows (D1)
- [ ] 2.3 `render()`/`renderPass()` detail SQL without grouping, measure row values, masked values, ordering by every column, result columns and kinds
- [ ] 2.4 Unit tests in `packages/query`: SQL shape, refusals (anchor, aggregate calc, `~agg`, count(*), measure filter, partition, unreachable field), row filter applied, unreachable rule refused, masked column, semi-additive latest rows, dimension-measure root, deterministic order, spec without `detail` unchanged

## 3. API

- [ ] 3.1 Check the cache key covers `detail`; integration tests through `/api/models/:id/query`: detail rows sum to the aggregate, limit truncates, row-restricted user sees only their rows, unreachable rule refused, masked column, hidden column refused, detail and aggregate don't share cache, detail in `/batch` and SQL preview
- [ ] 3.2 Integration test: saving a report with `drillThrough` with and without the write feature, and an invalid setting refused

## 4. Report package

- [ ] 4.1 `through.ts`: `throughAnchor`, `throughColumns`, `throughFilters`, `throughSpec`, point eligibility (D3)
- [ ] 4.2 Validation of drill-through settings in `validate.ts` (needs a measure, columns, row counts, limit, target not itself)
- [ ] 4.3 Edit helper to set/clear a block's drill-through; Turn into, duplicate and paste keep it
- [ ] 4.4 Unit tests: context from table row, crosstab cell and totals, chart mark, KPI; null values; measure filters dropped; drill and section filters; periods replaced by resolved dates; anchor selection for calcs, `~agg` and aggregated dims; filters classified by resolved role; masked and timestamp points not offered; unreachable columns dropped; validation problems

## 5. Web app

- [ ] 5.1 `ThroughHandler` in `BlockLoadView`; clickable measure cells in `TableView` and `CrosstabView` (totals included); KPI value button; chart mark menu in `Chart` and `TemplateChart`
- [ ] 5.2 `DetailRowsDialog`: runs the spec, names the table and dropped columns, context chips, rows table with formats and masks, truncation note, errors (incl. `query_too_large`) with retry
- [ ] 5.3 Target report: navigate with `?through=`; `ReportDocument` reads it, applies filters to every block (skipping unknown fields and those beyond the cap), banner with skipped fields and Clear; export, print and schedule disabled while it applies
- [ ] 5.4 Properties section: Off / Show rows (columns without row counts, limit) / Open report (same-model reports, not itself), with help text on which table's rows are listed
- [ ] 5.5 Browser commands `blocks.drillThrough.get|set|clear` with help text
- [ ] 5.6 Component tests: table cell opens dialog with the right spec, crosstab total, KPI, chart menu, not offered in the editor, hierarchy drill plus section context, target banner/skips/clear/export disabled, properties editing, commands

## 6. End to end

- [ ] 6.1 Playwright: author turns on Show rows, reader opens rows from a table cell; Open report applies filters; screenshots light and dark
