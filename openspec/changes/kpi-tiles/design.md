# Design

## Context

Data blocks (table, chart, crosstab) are a zod discriminated union in `packages/shared/src/reports.ts`. `packages/report` turns a block into `BlockSpecs` (`main` plus optional `rowTotals`, `colTotals`, `grand`); the web app, the run worker, the export service and share links iterate those parts generically through `RUN_PARTS`. Period filters are `in_period` filters whose value is a token (`this:month`, `todate:quarter`, `last:7:day`, `range:a:b`) resolved by `packages/query` with the server clock and the report's time zone, and recorded as resolved period dates on results and runs.

## Goals / Non-Goals

**Goals:**
- A fourth data block type, `kpi`, that reuses filters, sections, runs, exports, formats and highlight rules instead of parallel machinery.
- Comparison periods resolved on the server with exactly the clock and zone of the current period.

**Non-Goals:**
- Sparklines, several measures per tile, drill, Turn into, colour scales, custom comparison offsets.

## Decisions

### D1. Block shape

```ts
KpiBlock = {
  ...BlockBase,               // id, tabId, title, layout, filters, sort (sort unused)
  type: "kpi",
  measure: FieldId | null,    // default null → incomplete
  target?: { kind: "value"; value: number } | { kind: "measure"; field: FieldId },
  comparison?: { field: FieldId; period?: PeriodToken; against: "period" | "year" },
  better?: "higher" | "lower", // absent = higher
  format?: ValueFormat,        // absent = model format
  conditional?: { rules: HighlightRule[] }, // strict object: no scale
}
```
`isDataBlock` stays "not text and not image", so KPI is a data block everywhere. `DataBlockSchema`, `BlockSchema`, `BLOCK_TYPE_NAME` (shared) and the web `BLOCK_TYPE_LABEL`/`TYPE_LABEL` maps gain `kpi`. Turn into's target type excludes `kpi`. Alternative: a "KPI" chart template — rejected, charts are ECharts option documents and can't carry target/compare semantics or export as one row.

### D2. Queries

`blockQueries` for a KPI:
- `main`: no dimensions; measures `[measure, target.field?]`; filters = report + block filters, plus `comparison.field in_period comparison.period` when a period is set.
- `comparison` (new `BlockSpecs`/`RUN_PARTS` part): the same measures as `main` (so block filters on the target measure stay valid); the same filters with every `in_period` filter whose field is `comparison.field` rewritten to the shifted token (D3). If none exists, or any other filter on that field is fixed (between, gte…), which can't move back, the block is `ready` for `main` but carries a `comparisonProblem` and no `comparison` spec. A stored run or print with no `comparison` part says so on the tile instead of an empty change.
Sections add the partition field to both parts. `sectionSplitter` splits `comparison` like `main`; `tabSections` takes section values from `main` and `comparison`, except a KPI's comparison when the section field is its comparison field (earlier dates would become sections). Hard-coded part lists (`ReportTabPage`, `BlockView`, `RunDocument` labels) include `comparison`.

### D3. Derived period tokens

A separate `parseQueryPeriod` in `packages/shared/src/periods.ts` accepts the existing tokens plus `prior:<base>` and `yearago:<base>` (`base` any existing token, not itself shifted). Only `packages/query` (spec validation and plan resolution) uses it; `parsePeriod` and everything built on it (report validation, period pickers, prompt editors) are unchanged. `periodLabel` labels derived tokens ("This month, period before", "This month, a year earlier") because run documents and period captions show recorded tokens.
Resolution shifts *today* and resolves the base again, which keeps calendar units whole:
- `prior`: today − 1 unit for `this|previous|todate:<unit>`; − n units for `last:n:<unit>` (n days for `day`); − 1 day for `today|yesterday`; `range:a:b` moves back by its inclusive length in days (b − a + 1).
- `yearago`: today − 12 months, except week-unit bases (`this|previous|todate:week`, `last:n:week`) which move back 364 days so weeks stay Monday-to-Sunday; `range` ends each move back 12 months.
Month arithmetic clamps the day to the target month's end (31 May − 3 months = 28 Feb; 29 Feb − 12 months = 28 Feb). Resolved dates land in `resolvedPeriods`, so runs and exports record them. Alternative: computing a `range:` token in the browser — rejected, it would use the client clock and break runs and near-midnight consistency.

### D4. Shaping values

A pure `kpiValues(block, results)` in `packages/report` returns, per result (or per section), `{ value, target, ofTarget, previous, change, changePct, direction, tone }`. Values are read from the first row of `main` and `comparison`; a missing row (a section with no data) and SQL NULL both read as empty. Masked values read as masked. Ratios use plain numbers; an empty, masked, zero or non-finite denominator yields `null` ("—"). Tone: positive when the change agrees with `better`, negative when it disagrees, neutral at zero. The web view, export and print use it so the numbers agree everywhere. Formats: value, fixed target, previous and change use the KPI value format (or the measure's model format); a measure target uses its own; percentages use a percent format with one decimal.

### D5. Highlight rules

KPI rules reuse `HighlightRuleSchema` and the existing rule matcher in `packages/report/src/conditional.ts`; validation reuses the column-rule checks against the measure's kind. The view reuses the conditional CSS classes and icons.

### D6. Exports

`blockData` gets a KPI branch: columns `<measure label>`, then `Target`, `% of target` (with a target), then `Previous`, `Change`, `Change %` (with a comparison); in sections the section field leads and there is one row per section value. Percent columns are fractions with a percent format so XLSX holds numbers. The PDF row-notice logic in `apps/api/src/export/service.ts` treats KPI like a one-row block. PDF/print render the same `KpiView` component.

### D7. Runs storage

`run_queries.part` has a CHECK constraint (Postgres default name `run_queries_part_check`) listing the parts; migration `0021_kpi_run_part.sql` drops it `IF EXISTS` and adds a named one including `comparison`. Older runs are untouched.

### D8. Editor and commands

The insert menu and block pickers gain KPI. A KPI has one zone, `value` (measures only, single field): `BLOCK_ZONES`/`zoneIds`/drop and remove helpers in `edit.ts` treat `measure` as a one-element list; `parts.ts` exposes a `value` part so selection and properties work. Properties for a KPI: title, value format, target (none / number / measure), comparison (date field, optional period from the relative-period options, "period before / a year earlier"), "Higher / Lower is better", and the highlight-rules editor without scale. `blockFields` includes measure, target measure and comparison field so field-in-use checks and alerts work; alerts read `main` only. Browser commands gain `kpis.add` and KPI settings, with help text.

### D9. Write feature

`WRITE_FEATURES` gains `kpiTiles`; `writeFeaturesUsed` reports it for any block of type `kpi`. The current client declares it.

## Risks / Trade-offs

- [New period token forms accepted by the query API] → only derived forms of already-valid tokens, through an engine-only parser; saved filters and pickers never see them.
- [A KPI period and a report period on the same field] → both are shifted and still ANDed, so they must overlap to show anything; the editor hint suggests leaving the KPI period empty when the report has a period prompt.
- [Old clients reading a report with a KPI] → they fail to parse the block as before for any newer feature; write protection stops data loss.
