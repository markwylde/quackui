# Proposal

## Why

Readers can't select a value in one block to filter the others (#46). To see "Toys" across a report they edit a report filter or open the editor; there is no quick, temporary way to follow a value from a chart into the tables beside it.

## What Changes

- An author can turn on **Clicks filter other blocks** for a table, chart or crosstab. In Reading, clicking a value there selects it instead of drilling: a table cell's dimension value, a crosstab row or column header, or a chart mark (its category, plus its series value when the chart has one).
- Every other data block on the same tab re-queries with the selection as extra filters, unless its author turned off **Filtered by other blocks** (on by default). Selections from several blocks combine.
- The selected value is highlighted in its block. A **Filtered by** bar above the tab's blocks lists each active selection with a remove button and a **Clear all**. Clicking the selected value again also clears it.
- Selections belong to the viewer's session: never saved, not in the URL, not used by runs or schedules. Refresh and exports of the current view include them, as they include drill.
- New write feature `crossFilters`: clients that don't declare it can't save reports that use either setting.
- Browser commands: `blocks.setProperties` takes both settings; a `reports.crossFilter` view command sets or clears a block's selection.

Out of scope: several selected values in one block, lasso or range selection, selecting KPI values or measure cells, cross-filtering across tabs, per-pair interaction matrices, keeping selections in the URL, cross-filter in embeds and share links.

## Capabilities

### Modified Capabilities

- `reports`: cross-filter settings, selecting values in Reading, the Filtered by bar, and the write protection.

## Impact

- `packages/shared`: `crossFilter` and `ignoreCrossFilters` on data blocks; `crossFilters` write feature.
- `packages/report`: selection model and `applySelections` (pure); turn-into keeps the settings.
- `apps/web`: Properties toggles, selection clicks in tables, crosstabs and charts, the Filtered by bar, browser commands.
- No migration, no new dependency.
