# Design

## Context

Report blocks are turned into aggregate query specs by `blockQueries` in `packages/report`; the web viewer posts them to `/api/models/:id/query` (and `/batch`), where `apps/api/src/query/service.ts` normalises the spec, plans it with the caller's effective row filter and column access (`packages/query` `plan()`), renders SQL and caches by a key that includes the normalised spec and the caller's access. Every query groups: a dimensions-only query is `SELECT … GROUP BY`, a measure query is one aggregation pass per fact table merged on the dimensions. Hierarchy drill (`packages/report/src/drill.ts`) is viewer-only state that adds `eq` filters and swaps a level.

There is no way to list the un-aggregated rows behind a value, and no way to send a reader to another report with context.

## Goals / Non-Goals

**Goals:**
- One server path for detail rows: a mode of the existing query API, so row security, column security, the row cap, the limiter, timeouts and the cache all apply unchanged.
- The context filters are computed once, in pure code in `packages/report`, and shared by the dialog and the target report.

**Non-Goals:**
- Drill-through in share links, embeds, runs, print/PDF and exports; exporting detail rows; a new API route; saving drill-through state.

## Decisions

### D1. Detail query mode

`QuerySpec.detail?: { measure: FieldId }` (the anchor). `normalise()` sets `detail` only when present, so existing cache keys don't change, and the cache key (hash of the normalised spec) separates modes and anchors. Batch and SQL preview carry the spec as is. In `plan()` a detail spec:
- resolves fields as usual, then adds `invalid_query` problems for: an anchor that isn't a plain model measure (calculations, `~agg` ids and aggregated dimensions are refused); any requested measure that is an aggregate calculation output, an `~agg` override, or a plain measure with neither `column` nor row `expr` (row counts); any filter on a measure; a `partition`.
- roots the single pass at the anchor's table, as an aggregate pass of a model measure is (only `dim~count_distinct` refs are re-rooted there, and those are refused as anchors). It joins what the dimensions, dimension filters, measure row values (`exprTables`) and rule tables need via `joinsFor(joinTree(root))`. A field whose table isn't in the root's tree is `incompatible`, naming the field.
- applies the row filter like a measure pass: `none` → `FALSE`; `anyOf` whose rule tables the root can't reach → `row_security_unreachable` (no open-reference shortcut: detail rows are fact rows).
- for a semi-additive anchor whose `over` dimension isn't fixed by an `eq` filter, keeps only rows whose `over` value equals the latest one among the filtered, row-secured rows (`max(o) OVER ()`), which are the rows the aggregate of the clicked cell reads. When `over`'s table isn't in the root's tree the query is `incompatible`, naming the anchor, rather than listing every snapshot.
- `Plan.detail = true`; `dimensionsOnly = false`.

`renderPass` for a detail plan selects `dimExpr(d) AS d{i}` and each measure's row value (`rowExpr` of its `expr`, else its column; masked → `maskedSql`) `AS m{k}` with no `GROUP BY`. `render()` uses the single pass (`FROM p0`), outputs `p0.m{k}`, orders by the requested sort, then every output column ascending (nulls last) so a cut by the limit is stable. Result column kinds: dimensions as now; measures from the column's catalog type (`kindOfType`) or `exprKind`; model formats carried like plain measures. Alternative: a dimensions-only query with every detail field as a dimension — rejected, it collapses duplicate rows and can't show amounts, which are measures in most models.

### D2. Block setting

```ts
DrillThroughSchema = z.union([
  z.strictObject({ columns: z.array(FieldId).min(1).max(50), limit: z.number().int().min(1).max(10_000).optional() }),
  z.strictObject({ report: z.string().uuid() }),
]);
```
Optional `drillThrough` on table, chart, crosstab and KPI blocks (`BlockBase` is shared with content blocks, so it goes on each data block schema). `DEFAULT_DRILL_THROUGH_LIMIT = 500`. A `drillThrough` write feature is detected in `writeFeaturesUsed` when any block has the key. Report validation (`validate.ts`) checks the block has a measure, the columns exist in the report field index, aren't measure-role calculations (model `mc:` or report calcs with aggregate formulas) or `~agg` refs or measures without a row value, and are unique, and that a target isn't the report itself. Turn into, duplicate and paste copy blocks with spread, so the key survives; `turn.ts` is checked to keep it.

### D3. Context and specs (`packages/report/src/through.ts`)

`type ThroughPoint = { measure: string | null; values: Record<string, ResultValue> }` — the clicked measure (null for a row/mark without a specific one) and the dimension values of the cell or mark, by field id of the effective block.

- `throughAnchor(block, point, report, model)`: the clicked measure when it is a plain model measure (an `~agg` id of a measure is reduced to its base; a `dim~agg` aggregated dimension gives null); for a calculation, the first model measure in its `calculationClosure`; for a chart mark without a known series measure, the chart's first measure; else null → drill-through not offered.
- `throughColumns(columns, anchor, model)`: splits the Show rows columns into those the anchor's root can reach (BFS over `model.joins`, mirroring `joinTree`) and those it can't; the dialog names the dropped ones.
- `throughFilters(original, report, model, ctx, point, resolvedPeriods)`: report filters with answers (`reportFilters`), the block's filters on dimensions (a filter is dropped when its field resolves to a measure role: measures, `~agg` refs of measures or dimensions, and measure calculations), `drillFilters(ctx.drill)`, the section value as `eq` (null → `is_null`), a KPI's own comparison period as `in_period`, and per point value `eq`/`is_null`. Every `in_period` filter is replaced by `between` with the block result's `resolvedPeriods` entry for that field and token when present. Duplicates are removed. More than 50 filters → a problem for Show rows, and Open report isn't offered for that point.
- `throughSpec(...)`: `{ detail: { measure: anchor }, dimensions: columns of role dimension, measures: columns of role measure, filters, sort: [], limit }` through `withCalculations` and the report time zone.

A point doesn't offer drill-through when a dimension or section value is masked (the same rule hierarchy drill uses in `BlockResultView`) or a date-kind value isn't a `YYYY-MM-DD` string (timestamps would widen to the whole day). Number values are passed exactly as returned (strings for big integers), as hierarchy drill does.

### D4. Viewer interaction

`BlockLoadView` builds a `ThroughHandler = { can(measure): boolean; open(point) }` when the block has `drillThrough`, mode is viewer and an anchor exists. It is passed next to the existing `DrillHandler`:
- `TableView`: measure cells render as a button (same look as `DrillValue`) calling `open({ measure: id, values: <row's dimension values> })`.
- `CrosstabView`: measure cells, including row/column/grand totals, open with the row and column keys the cell covers.
- Charts (`Chart`, `TemplateChart`): a mark click with drill-through opens a small menu at the pointer with "Drill to <level>" (when hierarchy drill applies) and "View rows"/"Open <report>"; without drill-through the click behaves as now. The point values are the mark row's dimension columns; the measure is the mark's series measure when known, else the chart's first measure.
- `KpiView`: the value becomes a button opening with no point values.

Show rows opens `DetailRowsDialog` (Radix dialog already in `components/ui`), which runs the spec through `api.query` (single query, cache `use`), names the listed table ("Rows of Sales") and any dropped columns, renders a synthetic table block (`newBlock("table")` with the detail columns, model formats, masked cells) in `TableView` with paging, shows context chips (label: formatted value), the truncation note ("Showing the first N rows") and errors via `describeError` with retry.

### D5. Target report

Open report navigates to `/reports/<id>?through=<base64url(JSON {from, filters})>`. `ReportDocument` reads and zod-validates the param; filters whose field isn't in the target's report field index (report calculations of the source, hidden fields) are skipped and listed. The remaining filters are passed into every `blockQueries` call as `ctx.through` and appended after drill filters; per block, those on fields its measures can't reach (intersection of `reachableTables` from each model measure's table; not checked for calculations) and those beyond the 50-filter cap (one slot is kept for a KPI's comparison period) are dropped and named in the banner instead of failing the block. While context filters apply, export, print and schedule actions are disabled with a note to clear them first (they run the saved definition on the server). A banner above the tabs lists "Field: value" pairs, the skipped fields, and a Clear button that removes the param. The param is ignored in the builder, share links and embeds. The reader opens the target with their own access; a missing or unreadable target is the normal not found page.

### D6. Properties and commands

A "Drill-through" section in the block properties (table, chart, crosstab, KPI): Off / Show rows / Open report. Show rows: ordered field picker (prefilled with the block's dimensions and plain measures when first turned on, else the anchor table's first reachable dimension; not offered without an anchor), remove/reorder, row limit input. Open report: a select of readable reports on the same model (from the reports list API), excluding the current one. Edits go through the draft and undo history like other properties. Browser commands `blocks.drillThrough.get|set|clear` use the same edit helper and validation.

## Risks / Trade-offs

- [Large fact tables] Detail queries can scan a lot → bounded by the limit and the row cap, and run under the existing limiter, timeout and memory limit.
- [Chart click change] Charts with drill-through now open a menu instead of drilling at once → only when the author turned drill-through on.
- [URL length] Context filters in the URL → at most 50 filters, values capped at 1,000 chars by the filter schema; acceptable.
- [Different anchors] Rows of a calculation use its first model measure's table, which may not be every table the calculation reads → the dialog names the table, and the properties help text says so.
- [Sum may differ] Detail values sum to the aggregate only for `sum` measures without a semi-additive shortcut being bypassed; averages, counts and distinct counts list the rows they read, not values that add up.
