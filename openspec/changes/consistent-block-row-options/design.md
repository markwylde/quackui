# Design

## Context

See proposal.md for motivation.

- A table's `limit` goes into its query as the engine's top N. Its paging is a constant (`TABLE_PAGE_SIZE = 250`) in `TableView`, shared by `CrosstabView`.
- A crosstab's main query returns one row per row-combination × column-combination, so an engine limit on it would cut cells, not crosstab rows. Its totals come from separate coarser-grain queries (`rowTotals`, `colTotals`, `grand`).
- `pivot()` in `packages/report` turns those results into the grid; both the editor, Reading and kept runs draw through it and through the same two views.
- The main checkout has uncommitted query-engine work (`packages/query`), so this change stays out of the engine.

## Goals / Non-Goals

**Goals:**
- One pair of row options, Max rows and Rows per page, with the same meaning and controls on tables and crosstabs.
- Saved reports keep rendering exactly as they do now.

**Non-Goals:**
- Server-side paging: pages are still slices of the returned result.
- Totals that cover only the rows shown in a cut crosstab (decided with the user: totals cover all rows, with a note).
- Rows-per-page for charts.

## Decisions

### Crosstab Max rows is applied in `pivot()`, not in the query
`CrosstabBlock` gains `limit` (same `Limit` schema as tables). `pivot()` builds the full list of row keys, then keeps the first `limit`; the grid reports `totalRows` and `rowsCut`. Every consumer (editor, Reading, runs) gets the cut for free and row-total lookups keep working because they are keyed by row tuple.

*Alternative: a "top N row combinations" feature in the query engine*, applied to the main and totals queries so totals match the rows shown. Rejected for now: a new engine concept across multi-pass SQL, in files with uncommitted work, for behaviour the user did not ask for.

*Alternative: put the limit on the `rowTotals` query only.* Saves nothing unless the main query is also cut, which needs the engine feature above.

Consequence: a cut crosstab still fetches every cell up to the server row cap. If that cap truncates the main result, the existing "data incomplete" warning shows as today.

### Totals note instead of changed totals
When `rowsCut` is true and the grid has column totals or a grand total, the block footer adds "totals cover all rows" to the "Showing the first N of M rows" note. Row totals are per row and need no note.

### `pageSize` is one optional field: a number or `"all"`
`pageSize: z.union([z.literal("all"), z.number().int().min(10).max(1000)]).optional()` on table and crosstab blocks. Absent means 250, so existing reports are unchanged and unedited blocks don't grow a field (the same approach as `fixedHeaders`). A shared helper in `packages/shared` (`rowsPerPage(block)`) returns the effective size (`Infinity` for `"all"`), and both views take it instead of the constant.

*Alternative: two fields (`paged: boolean`, `pageSize: number`).* Rejected: an invalid combination to validate and one more thing to carry through turn-into.

### One Properties control set for both block types
The existing Max rows input moves from "not crosstab" to "table, crosstab, or chart" (charts keep their series rule). Below it, for tables and crosstabs, a Rows per page select: Off, 10, 25, 50, 100, 250, 500, 1000. Choosing 250 clears the field. A saved size outside the presets (set through the command API) shows as its own option.

### Turn-into carries both options
`turn()` keeps `limit` for table, crosstab and series-less chart targets, and `pageSize` between table and crosstab. A table → crosstab turn no longer reports "top N" as dropped. A chart → crosstab turn carries the chart's limit as the crosstab's Max rows; a new crosstab from nothing still has none.

### Unpaged rendering is not capped
With Rows per page Off the view renders every returned row (up to the 10,000 Max rows ceiling for tables, or the server cap when Max rows is cleared). Decided with the user; Max rows is the guard.

## Risks / Trade-offs

- [A large unpaged block is slow to draw] → Off is opt-in, the default stays 250, and Max rows bounds it.
- [Totals of a cut crosstab don't add up to the rows shown] → the footer note says totals cover all rows; revisit with an engine-side top N if users need matching totals.
- [Cutting after the fetch wastes query work on big crosstabs] → accepted; same cost as today's uncut crosstab.

## Migration Plan

No data migration. Both fields are optional and absent in saved reports; rollback is a code revert (reports saved with the new fields would have them stripped by the old schema on next save).
