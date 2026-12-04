# Proposal

## Why

Readers can't go from an aggregate to the rows behind it (#47). A table cell, crosstab cell, chart mark or KPI value is a sum or count with no way to see which records make it up, so readers export the data or ask an author to build a second report by hand.

## What Changes

- **Drill-through setting per data block** (table, chart, crosstab, KPI), off by default. The author turns it on in the block's properties and picks one of:
  - **Show rows**: the columns to list (any model or report dimension, and measures shown as each row's value) and a row limit (default 500, at most 10,000).
  - **Open report**: another report the reader is sent to with the clicked context applied as filters.
- **Opening detail rows in context**: in the report viewer a reader clicks a table or crosstab measure cell (totals included), a chart mark, or a KPI value. With Show rows, a dialog lists the rows behind it: filtered to the report filters and prompt answers, the block's dimension filters, any hierarchy drill and section, and the clicked cell's or mark's dimension values. Period filters use the dates the block was computed with.
- **Detail queries in the query engine**: a query can ask for detail rows of one measure's fact table instead of aggregates: one result row per fact row, no grouping. Dimensions are shown as they are; measures as each row's underlying value. Report and model calculations over aggregates and row counts can't be shown in detail. Semi-additive measures list the rows at the latest date, as their aggregate does.
- **Row security, column security and row limits**: detail queries go through the same query API, so the caller's effective row filter, column access (hidden fields refused, masked values shown as "•••") and the server row cap apply. The dialog says when rows were cut by the limit.
- **Open report**: the target opens in the viewer with the context filters on every block, a banner listing them, and a way to clear them. Fields the target doesn't know, or beyond a block's filter limit, are skipped and named in the banner; export, print and schedule are unavailable until the filters are cleared. The reader needs access to the target report as usual.
- New write feature `drillThrough`: clients that don't declare it can't save reports whose blocks have drill-through settings.
- Browser commands read, set and clear a block's drill-through setting.

Out of scope: drill-through in share links, embeds, runs, prints and exports; exporting the detail rows; drill-through from a dimension-only table; passing context to reports on other servers or as URLs.

## Capabilities

### New Capabilities

- `drill-through`: the block setting, opening detail rows from a cell, mark or KPI value, the detail dialog, opening a target report with context filters, and its write protection.

### Modified Capabilities

- `query-engine`: detail queries (one row per fact row) alongside aggregate queries.
- `row-level-security`: enforcement on every path names detail rows.
- `column-security`: enforcement on every path names detail rows.
- `browser-commands`: drill-through setting commands.

## Impact

- `packages/shared`: `QuerySpec.detail`, `DrillThroughSchema` on data blocks, `drillThrough` write feature.
- `packages/query`: plan and render detail queries (single pass rooted at the anchor measure's table, no grouping), refusals for aggregate-only fields and measure filters, cache key.
- `packages/report`: detail spec and target filters from a block, its context and the clicked point; validation of drill-through settings; edit helpers.
- `apps/api`: no new route; integration tests through `/api/models/:id/query` for row security, column security and the row cap.
- `apps/web`: clickable measure cells, chart mark menu and KPI value in the viewer; detail rows dialog; properties section; target report filter banner reading the URL; browser commands.
- No migration, no new dependency.
