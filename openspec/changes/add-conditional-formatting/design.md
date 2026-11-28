# Design

## Context

Table columns are objects (`field`, label, width, format, align); crosstab `measures` is a list of field ids. Both render from returned results. Chart appearance is handled separately by ECharts options.

## Goals / Non-Goals

**Goals:** one pure evaluator shared by every renderer; no query changes.

**Non-Goals:** conditions on other fields or on values not shown, whole-row highlighting, formula conditions, relative-date conditions, data bars, top or bottom N rules, custom colours, chart formatting, crosstab dimension headers.

## Decisions

### D1. Storage
- `TableColumn.conditional?: { rules, scale? }`.
- `CrosstabBlock.measureFormats?: Record<fieldId, { rules, scale?, includeTotals? }>`. A map avoids turning `measures` into objects, which would rewrite pivot, drill and edit code. Edit functions rename or delete keys with their measures; validation rejects keys not in `measures`. A bare-string table column stays valid.
- A rule is `{ id, op, values, tone, apply: "fill" | "text", bold, icon?, note? }`, refined to require `bold` or `icon`. Its operators are separate from query filter operators.

### D2. Evaluation
`packages/report/src/conditional.ts` maps value kind, value and rules to a semantic style (tone or scale step), never a colour. Web maps tokens to CSS variables per theme. Scales use 9 discrete steps with a fixed text colour per step, so contrast can be tested exhaustively. Large integers and long decimals arrive as strings from `apps/api/src/query/convert.ts`, so numeric rules compare exact decimals (a small string comparator, no `Number()` conversion), and numeric thresholds may be numbers or decimal strings. `Infinity` and `-Infinity` order above and below all numbers; `NaN` matches only "is not empty". Scale positions may be approximated as doubles, since they only pick one of 9 steps. Percent columns compare the underlying value; the editor shows the displayed unit and converts by shifting the decimal point. Dates compare calendar days in UTC. Schemes are `blue`, `green` and `amber` (sequential) and `red-green`, `red-blue` and `orange-blue` (diverging).

### D2a. Save validation needs column kinds
`checkAgainstModel` calls `validateReport` without column kinds, so a Min or Max looks numeric with `kindKnown: false`. The save path passes `MeasureKinds` from the stored source catalogs, as the query service does. If a kind is still unknown, validation checks only the rule's shape, and the evaluator skips conditions and scales that don't suit the returned column kind.

### D3. Truncated results
Automatic ends use returned rows; the existing truncation note already says the data is partial.

### D4. Compatibility
Older schemas strip the new keys, so add `conditionalFormatting` to `writeFeatures` (introduced by `add-relative-date-filters`). `consistent-block-row-options` and `add-echarts-report-charts` also modify Turn into; this change only adds behaviour. Calculated fields need no special handling.

### D5. Export and delivery
Implemented by `export-report-data` (its task 8.1), which lands separately.

The XLSX builder reuses the evaluator and maps tones and scale steps to light-theme static cell styles (not Excel conditional formatting), keeping bold. Excel has no equivalent of the icon, so each rule-matched cell also gets a cell comment with the rule's note or condition; the cell value is untouched, and comment text is plain text. This supersedes `export-report-data`'s non-goal of no styling beyond number formats and bold headers. PDF and Print inherit the viewer's rendering. CSV holds values only. Run exports use the run's definition, and delivered files follow. Alerts ignore formatting. The XLSX library chosen in `export-report-data` must support fills, font colour and comments; check before building.

## Risks / Trade-offs

- [Large tables are re-evaluated on render] → compute scale extents once per result and evaluate only visible cells.
- [Six tones limit branding] → this keeps contrast guaranteed in both themes.
