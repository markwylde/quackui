# Design

## Context

The viewer (`ReportDocument.tsx`) keeps per-block drill state in memory and passes it to block loading, refresh and export, which all call `blockQueries(block, report, model, ctx)`. Clicks on dimension values go through one `DrillHandler` (`can`, `drill`) shared by `TableView`, `CrosstabView`, the legacy `Chart` and `TemplateChart`. Report and block filters are ANDed by the query engine.

## Goals / Non-Goals

**Goals:** opt-in click-to-filter from tables, crosstabs and charts to the other blocks on a tab; visible, clearable selections; authors choose which blocks send and which receive.

**Non-Goals:** multi-value or range selection, measure-cell selection, cross-tab filtering, saved or shareable selections.

## Decisions

1. **Settings on the block.** `crossFilter?: true` (sends) and `ignoreCrossFilters?: true` (does not receive) live on every data block; absent means off/receives, so existing reports are unchanged. A pair matrix was rejected: two switches cover the common cases and stay readable in the Properties pane. KPI tiles can only receive (nothing to click).

2. **A selection is a few equalities.** `Selections = Record<blockId, { field, value }[]>`. A table cell or crosstab header selects one field; a chart mark selects every unmasked dimension value of its row (category and series). One selection per block: clicking another value replaces it, clicking the same value clears it. Empty values and masked columns can't be selected, as with drill.

3. **Applied as a viewing definition.** `applySelections(def, selections)` (pure, `packages/report/src/crossfilter.ts`) returns a definition whose receiving blocks on the source's tab carry the selections as extra `eq` block filters; the source block and blocks on other tabs are returned as the same objects. The viewer passes this definition to block loading, refresh and export, so specs, cache keys and the refresh plan follow selections without new plumbing; `blockQueries` still enforces the query filter limit. Runs and schedules use the saved definition, so selections never reach them. Selections whose block is gone (or no longer sends) are ignored.

4. **Clicks select instead of drilling.** In a sending block, the viewer swaps the drill handler for a selection handler with the same shape plus `selected(field, value)`, so every view gets selection with the existing click targets. Drill stays available in blocks that don't send. A selected table cell or crosstab header renders pressed (`aria-pressed`) and highlighted; chart marks are not restyled (the Filtered by bar names the selection), which keeps authored chart options untouched.

5. **Write feature `crossFilters`** for either setting, so an older editor tab can't silently drop them.

## Risks / Trade-offs

- [A selected dimension can't be joined to a receiving block's measure] → that block shows the usual "incompatible field" problem; the author can turn off Filtered by other blocks for it.
- [A selection plus many block filters exceeds the query filter limit] → the block shows the existing limit message.
