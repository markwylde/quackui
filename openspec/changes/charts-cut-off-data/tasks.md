# Tasks

## 1. Query spec and result schema

- [x] 1.1 Add `folds` (1–2 entries, `{ field, count }`, count 1–1,000) to `QuerySpecSchema` and `folds` metadata to `QueryResultSchema` and `ShareResultSchema` in `packages/shared`; verify with schema unit tests (valid, three folds, bad count, empty list, results without `folds` still parse)
- [x] 1.2 Validate folds in `packages/query` `resolve()`/`plan()` (dimension, not partition, not twice, no limit, no detail) as `invalid_query` problems naming the field, keeping a "caller set a limit" flag through `normalise()`; verify with spec validation tests
- [x] 1.3 Keep folds in the normalised spec used for the cache key; verify with a test that specs differing only in fold count hash differently and that unfolded specs hash as before

## 2. Folding SQL

- [x] 2.1 Render folded queries in `packages/query/src/sql.ts` per design D2 (`fullrows`, `top_k`, `left_k`, folded passes in every `renderPass` branch, `fk` key union, analytic windows partitioned by `o_k`, order, trailing count columns) and expose fold columns in `Compiled`; verify with SQL unit tests
- [x] 2.2 Strip fold columns into `QueryResult.folds` in `apps/api/src/query/service.ts` and pass `folds` through share results (`apps/api/src/share/view.ts`); verify with engine tests over sample data in `packages/query/test/folds.test.ts` and API tests in `apps/api/test/query.test.ts`, together covering: top N plus Other sums to the unfolded total, distinct count in Other matches a filtered query, two fact tables, semi-additive measure, empty value inside and outside the first N, two folds keeping category order, fold per partition, measure filters before folding, percent of total, fewer values than N, row cap with folds, SQL preview, invalid folds answer 400

## 3. Report layer

- [x] 3.1 Add fold helpers (`isOther`, `otherRows`) in `packages/report`; remap folds in `splitResult()` (sections); verify with unit tests for sectioned results
- [x] 3.2 In `queries.ts`, give category charts folds (category at min(limit ?? 100, 100), series/split at 12, skipping the section field) and no limit; give other templates no limit; verify with `queries` unit tests for legacy, template, split and sectioned charts
- [x] 3.3 Set `maxRows: false` for non-category templates; let `chartRoleProblems` tolerate a saved limit on them; cap/drop limits in `turnInto`; verify with chart-contract, validate and turn tests
- [x] 3.4 Make `chartData` fold-aware (Other key, label, last position, `other` counts and flags, caps on named values only), keeping pie negative handling; verify with `chart` unit tests including "(empty)" beside "Other"
- [x] 3.5 Update truncation helpers per design D6 (folded results: truncated means server cut; old results unchanged); verify with truncation unit tests including a pre-change top-N snapshot
- [x] 3.6 Alerts: skip Other rows and mark the result incomplete when any exist; verify with alert unit tests

## 4. Web

- [x] 4.1 `BlockView`: replace a chart's plot with "Too much data to draw this chart. Add filters to narrow it." on a server cut, never show "Data incomplete" on charts, and skip cross-filter on Other marks; verify with web tests
- [x] 4.2 `Chart.tsx`, `legacyOptions.ts`, `cartesianTemplates.ts`: fold-aware keys, palette slots, pie ids, neutral "Other" colour, Other note ("Other combines N categories"), no drill/drill-through on Other category or series (click, keyboard, data view); verify with web tests
- [x] 4.3 `TemplateChart.tsx` and `specialTemplates.ts`: "Other" in tooltips and data view with combined count, non-interactive data view rows, range bar handles Other; verify with web tests
- [x] 4.4 Complete-data templates and run history use the server-cut message; verify with updated completeness tests
- [x] 4.5 Properties and picker: "Max categories" (1–100) on category charts, hidden on other templates, range bar described as a category chart; `blocks.setProperties` follows the same rules and help text; verify with Properties and browser-command tests

## 5. Exports

- [x] 5.1 Write "Other" in folded cells in CSV/XLSX chart exports and remap folds in `bySection()`; verify with export tests (two folds, sectioned descending, numeric/date folded field)

## 6. Integration

- [x] 6.1 Lint, typecheck and the full test suite pass (`scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh`)
- [ ] 6.2 E2E via `scripts/e2e.sh`: a top-N bar chart shows an "Other" bar and no "Data incomplete" warning; capture light and dark screenshots

## Workflow follow-up

- Archive the change after the PR merges.
