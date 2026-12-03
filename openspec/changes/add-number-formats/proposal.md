# Proposal

## Why

Table columns can only be shown as Automatic, Number, Percent or a date unit, and nothing else can be formatted at all: crosstab cells, chart values and model fields always use the automatic format (issue #44). Money shows as `1234567.5` instead of `£1,234,567.50`, and every report author has to format the same measure again in every table.

## What Changes

- Three new value formats join Number, Percent and the date units:
  - **Currency**: an ISO 4217 code (GBP, USD, EUR…) and 0–6 decimals, shown with the currency's symbol and digit grouping.
  - **Compact**: short scaled numbers such as `1.2K` and `3.4M`, with 0–6 decimals.
  - **Custom**: a number pattern in a subset of Excel's syntax that the app and spreadsheets render alike (`#,##0.00`, `0.0%`, `"£"#,##0.0,,"M"`, `0;(0)`), with quoted literal text, grouping, decimals, percent, thousands scaling and an optional negative section.
- Admins can give a model dimension or measure a **default format**. A model default applies wherever the field is shown, including share links, unless the report overrides it; a field switched to Count or Count distinct (other than a measure's own aggregation) does not inherit it.
- Reports override per field: table columns keep their column format; crosstab blocks and chart blocks gain per-field formats for their measures and dimensions. Properties offers the same Format control for each of them, with Automatic showing the model default when there is one.
- Formats apply in tables, crosstabs (cells, totals and dimension headers), charts (tooltips everywhere; data labels, value axis and category labels in column, bar, line and pie charts), conditional-formatting thresholds (percent units follow the effective format), Print and PDF, and XLSX cell formats. CSV keeps unformatted values. Date formats change only the display, never grouping.
- Drilling a field drops its report format; browser commands can read and set every format.
- Query results carry each column's model default format, so run history and run exports show the defaults the run was made with.
- A client that does not declare the new `valueFormats` write feature cannot save a report that uses a new format kind or per-field formats, or a model with default formats, so an outdated tab cannot silently drop them.

Out of scope: inferring formats from column names or types; defaults on model or report calculations (their columns can still be formatted per report); formatting values in alert messages and section headers; axis and label formats in template charts other than column, bar, line and pie; locale-specific patterns (separators follow the viewer's locale, as today); custom date patterns.

## Capabilities

### New Capabilities

- `value-formats`: the format kinds, the custom pattern language, how a value is shown in each format, and how the effective format of a field is resolved from report override and model default.

### Modified Capabilities

- `reports`: the column format list grows; crosstab and chart fields get per-field formats; Properties offers Format for them; formats follow their field through Turn into and replacement; write protection.
- `semantic-models`: dimensions and measures may carry a default format, edited in the model editor, validated, kept through refresh and merge, and write-protected.
- `query-engine`: result columns carry the model default format.
- `report-export`: XLSX applies the effective format of every exported column, crosstab field and chart field; PDF and Print show formatted values.
- `report-runs`: runs keep the formats they ran with.
- `share-links`: link views show effective formats, including model defaults.
- `conditional-formatting`: thresholds use percent units when the effective format is Percent.
- `browser-commands`: commands read and set formats.

## Impact

- `packages/shared`: value format schema and custom-pattern parser; `DimensionSchema`, `MeasureSchema`, `CrosstabBlockSchema`, `ChartBlockSchema`, `ResultColumnSchema`; write features.
- `packages/query`: result columns carry inherited default formats.
- `packages/catalog`: model validation of default formats against dimension kinds.
- `packages/report`: `formatValue`, effective-format resolution, chart point text, crosstab formatting, Turn into and field replacement.
- `packages/export`: XLSX number formats for every exported column.
- `apps/web`: Format control in report Properties (table, crosstab, chart fields) and the model editor; table, crosstab, chart, print views.
- `apps/api`: write-feature checks (through the shared lists); share-link result columns.
- `apps/web/src/browser`: format commands and help.
- No migration and no new dependency. Saved reports and models without the new properties show exactly as before.
