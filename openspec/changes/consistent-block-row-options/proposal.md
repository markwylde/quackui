# Proposal

## Why

Tables and crosstabs handle long results differently. A table has a Max rows (top N) option but its paging is fixed at 250 rows; a crosstab has no row option at all and always pages at 250. An editor can't cut a crosstab to its first rows, and can't choose a page size, or no paging, for either.

## What Changes

- Crosstab blocks gain **Max rows** (1–10,000): the crosstab shows its first N row combinations in its sort order. Its totals still cover every row, and the block says so.
- Table and crosstab blocks gain **Rows per page**: Off, or 10–1,000 rows. Off shows every returned row in one scrolling list. Blocks saved without the setting keep today's 250 rows per page.
- The Properties pane shows the same two row options, Max rows and Rows per page, for tables and crosstabs. Charts keep Max rows only.
- Turning a table into a crosstab (or back) keeps Max rows and Rows per page instead of dropping the top N.
- The browser command that configures block properties accepts both options for tables and crosstabs.
- New tables keep their default of 250 max rows. New crosstabs start with no Max rows, as today.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `reports`: table blocks page at a chosen size or not at all; crosstab blocks can be cut to a maximum number of rows and page the same way; turning between the two keeps the row options.

## Impact

- `packages/shared`: block schemas (`limit` on crosstabs, `pageSize` on tables and crosstabs). Saved reports stay valid; no migration.
- `packages/report`: pivot cuts rows to the limit and reports how many there were; turn-into keeps the options; validation.
- `apps/web`: table and crosstab views, block footer notes, Properties pane, browser command `blocks.setProperties`.
- No API, query-engine or database changes: the crosstab cut and all paging happen on the returned result.
