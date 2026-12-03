# Design

## Context

Today a format exists only on a table column (`ColumnFormatSchema` in `packages/shared/src/reports.ts`: number, percent, date). `formatValue` in `packages/report/src/format.ts` renders it, `numberFormatOf` in `packages/export/src/xlsx.ts` turns it into an XLSX `numFmt`, and Properties offers it for table columns only. Crosstab cells and headers, chart points, tooltips and axes use automatic formatting. Model dimensions and measures have no presentation settings. Query results (`ResultColumn`) carry id, label, role, kind and type, and runs store both results and the report definition.

## Goals / Non-Goals

**Goals:**
- One format type used by table columns, crosstab and chart fields and model defaults.
- One custom pattern language that renders the same in the app and in XLSX.
- Model defaults that reach every surface (live, runs, exports, API) without each surface looking up the model.

**Non-Goals:**
- Per-report locale or custom separators; formats use the viewer's locale for display as today.
- Format inference.

## Decisions

### D1. Extend the existing schema rather than add a parallel one
`ColumnFormatSchema` becomes the value format union with three more members: `{ kind: "currency", currency: /^[A-Z]{3}$/, decimals }`, `{ kind: "compact", decimals }`, `{ kind: "custom", pattern }`. It is exported as `ValueFormatSchema` / `ValueFormat`; `ColumnFormat` stays as an alias so existing code and saved reports keep working unchanged. Alternative — a new `FieldFormat` type mapped from the old one — would mean a definition migration for no user benefit.

### D2. Custom patterns: an Excel-compatible subset parsed in `packages/shared`
`parsePattern(pattern)` returns sections `{ prefix, suffix, minInt, minFrac, maxFrac, grouping, scale, percent }` or a problem message. The schema refines with it, so the API rejects invalid patterns with 400 and the editor can show the same message. Rendering uses `Intl.NumberFormat` on the absolute value with the parsed options (locale separators, like Excel), then adds the literals; a negative section renders with its own literals, otherwise `-` goes before the whole text (`-£42`, as Excel does). The grammar is restricted to patterns `Intl` and Excel render the same: the integer part ends in `0` (no `#,###`, which Excel shows as blank for 0) and decimals start with `0` (no `0.##`, which Excel shows as `3.`). For XLSX the parser re-emits the pattern with every literal quoted, so unquoted `£ € ¥ ₹` are never misread. Alternatives: ICU/`Intl` skeletons (not portable to XLSX) or a free-form template like `{value}` (cannot express decimals/grouping, and needs a second translation for XLSX).

### D3. Model defaults travel in query results
`DimensionSchema` and `MeasureSchema` gain `format?: ValueFormat`. When `packages/query` compiles result columns it attaches `format` for a dimension, a measure, or a measure/dimension ref whose aggregation is not `count`/`count_distinct` (see D5). Calculations get none. Because results carry the default, live views, runs (which store results), exports and API clients all see the same effective format with no extra model lookup, and a run keeps the defaults it was made with. The result cache keys on model version, and a default change creates a new version, so cached results never carry a stale default. Alternative — resolve defaults in the web from `FieldIndex` — would miss exports and runs and would show a run with today's defaults.

The editor still uses `FieldIndex` (which holds the model items) to label Automatic as "Automatic (Currency, GBP)".

### D4. Per-field overrides on crosstab and chart blocks
`CrosstabBlockSchema` and `ChartBlockSchema` gain `fieldFormats?: Record<FieldId, ValueFormat>`. Tables keep `columns[].format`. The name avoids `measureFormats`, which already means conditional formatting on crosstabs. One helper, `blockFieldFormat(block, field)`, reads either place, and `effectiveFormat(override, resultColumn)` = `override ?? resultColumn.format`. Turn into moves formats between `columns[].format` and `fieldFormats` for kept fields; aggregation change renames the key like it renames sorts; replacing or removing a field deletes its key; duplicate copies the block as is. Keys of fields no longer in the block are dropped on edit.

### D5. Count does not inherit
A measure's currency or percent is meaningless for a count of its rows. `inheritsFormat(aggregation, own)` is false when a ref switches to `count` or `count_distinct` and that is not the measure's own aggregation (a dimension ref has no own aggregation), true otherwise (sum, avg, min and max keep the unit; a row-count measure keeps its own default). One function in `packages/shared`, used by query compile and by the editor's "Automatic (…)" label. An explicit report override still follows the field to Count — it was chosen on purpose and the editor shows it.

### D6. Chart axes
Value-axis labels currently use a compact number formatter for legacy charts. If all measures on the axis share one effective format, the axis formatter derives from it: Number → compact number, Currency → `Intl` currency with `notation: "compact"`, Percent/Compact/Custom → the format itself. Otherwise compact numbers stay. A formatter set by the author in chart options still wins (existing rule). Tooltips and point text (`ChartPoint.text`) use each measure's effective format; category/series names use their dimension's. Template charts (`TemplateChart.tsx`, every other chart type) draw from raw ECharts data; only their default tooltip text, built from result rows, is formatted. Formatting their axes and labels would mean rewriting author-owned ECharts options and is left out.

### D7. XLSX mapping
`numberFormatOf(format)`: currency → `"<sym>"#,##0.00;-"<sym>"#,##0.00` with the symbol from `Intl.NumberFormat("en", { style: "currency", currency }).formatToParts` and the format's decimals, with a space after an alphabetic symbol (`"CHF "#,##0.00`); custom → the parser's quoted re-emission; compact → `#,##0` plus decimals (spreadsheets have no compact notation, and scaling would change what the cell appears to hold). Crosstab data cells and totals use their measure's format, row-header cells their dimension's, and column header text is built with `formatValue` and the column dimension's format (in `document.ts` and `PrintCrosstab.tsx`, which use `valueLabel` today).

### D8. Write protection
A new write feature `valueFormats` is added to `WRITE_FEATURES`. `writeFeaturesUsed` reports it when any table column uses currency/compact/custom or any block has non-empty `fieldFormats`; `modelWriteFeaturesUsed` reports it when any dimension or measure has `format`. The web keeps raw definitions, but an outdated tab's edit helpers rebuild blocks and its browser commands parse them with the old schema, which strips `fieldFormats`, and its Properties would offer no way to keep a new kind; the server-side check stops such a save from dropping formats.

### D9. Model validation
`packages/catalog` validation adds a problem when a dimension's default format does not fit its kind (date formats for `date`; number formats for `number`; none for `text`/`boolean`). Measures accept any format, since their kind depends on the source catalog (Min/Max of a date column is a date); a misfit just renders automatically (value-formats spec).

### D10. Drill, validation, share links and thresholds
- `applyDrill` drops the report format of the drilled field (table column `format`, `fieldFormats` key), since a Year format on Month values is wrong.
- Report validation does not reject `fieldFormats` keys for fields not in the block; display ignores them and edit helpers prune them. A format that does not fit the field's kind renders as Automatic (value-formats spec), so neither is an error.
- `apps/api/src/share/view.ts` copies result columns field by field; it must copy `format`.
- Threshold units (`thresholdText`, `ConditionalEditor`) take the effective format, so a Percent model default makes thresholds percent.

## Risks / Trade-offs

- [Locale differences between app and XLSX] → XLSX shows Excel's locale separators; acceptable and the same as Number today.
- [Currency symbol ambiguity, e.g. `$` for USD vs CAD] → `Intl` "symbol" display gives `CA$` where needed in the viewer's locale; XLSX uses the English symbol.
- [Result shape grows] → `format` is optional and additive; API clients ignoring it are unaffected.
- [Changing a display default creates a model version] → saving needs every source ready and re-checks row rules, and the new version invalidates the model's cached results. Accepted: defaults are rarely changed and versioning keeps runs reproducible.
- [Section headers and alert messages stay unformatted] → out of scope; they show raw values as today.
- [PDF locale] → PDFs are drawn in the renderer's locale, not the requesting viewer's.
- [Stale cached results without `format` right after deploy] → the cache key includes the engine version; bump it so old entries are not served.

## Migration Plan

No data migration. Deploy API and web together as usual; outdated tabs are protected by D8, and `ENGINE_VERSION` is bumped so results cached before the deploy are not served. Rollback: an older build strips `fieldFormats` and model `format` on read, but its `ReportDefinitionSchema.parse` throws on a table column with a currency, compact or custom format, so viewing, manual runs and scheduled runs of those reports fail. Before rolling back, find them with a JSON query on report definitions for those `kind`s and set the columns back to Number.
