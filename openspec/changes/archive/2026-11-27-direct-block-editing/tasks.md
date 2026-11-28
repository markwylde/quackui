# Tasks

## 1. Table column schema

- [x] 1.1 Add `TableColumnSchema` and `ColumnFormatSchema` to `packages/shared/src/reports.ts` and change `TableBlockSchema.columns` to an array of columns, enforcing these limits: label ≤ 200 with empty meaning absent, width 40–1000, decimals 0–6. Verify with new cases in `packages/shared/test/reports.test.ts`.
- [x] 1.2 Teach `normalizeDefinition` to read bare string columns as `{ field }`. Verify with a test that round-trips a legacy table definition through the schema (spec: "Table saved before column settings").
- [x] 1.3 Update `packages/report` readers (`queries`, `fields`, `pivot`, `chart`, `validate`) through a `tableFields(block)` helper, and keep `zoneIds(block, "columns")` returning field ids. Verify that `scripts/bun.sh run typecheck` passes and the existing `packages/report/test` suite is green.
- [x] 1.4 Update the writers (`addToZone`, `insertColumn`, `moveToIndex`, `removeFromZone`, `setAggregation`, drill swap, Turn into), keeping each column's settings when its ref changes. Verify with `edit.test.ts` cases: aggregation change keeps label/width/format, drill keeps width, and table→chart→table keeps fields.

## 2. Pure editing operations

- [x] 2.1 Add `{kind:"replace", zone, field}` to `DropTarget` and handle it in `dropOn`, keeping width/align and dropping label/format for tables, and refusing duplicates and wrong roles. Verify with `edit.test.ts` cases for "Replace a column" and a refused measure on crosstab rows.
- [x] 2.2 Add a `setColumn(block, field, patch)` action that is undoable through the history reducer. Verify with `edit.test.ts` and `apps/web/src/report-history.test.tsx` (one step per change, and no step when nothing changed).
- [x] 2.3 Add `Part` and `blockParts(block)`, which returns a block's parts in display order for table, chart and crosstab. Verify with unit tests for each block type.

## 3. Column rendering

- [x] 3.1 Extend `formatValue` with an optional `ColumnFormat` (number decimals/thousands, percent, date day/month/year). Verify with unit tests, including 0.125 → "12.5%" with 1 decimal and 61.9 → "61.90" with 2 decimals.
- [x] 3.2 Make `TableView` apply header text, `<colgroup>` widths (fixed layout with an 80px minimum for unset columns, scrolling sideways), alignment and formats, and tag `th`/`td` with `data-part="column"`/`data-field`. Verify with `report-components.test.tsx` (spec: "Column settings in Reading").

## 4. Selection model

- [x] 4.1 Replace `selected: string | null` in `ReportEditing.tsx` with `Selection = { blockId, part? } | null`, threaded through `CanvasApi`, Properties, the ribbon and the context menu. A removed field falls back to its block. Verify that typecheck passes and `reports.test.tsx` covers the fallback.
- [x] 4.2 Tag parts in `CrosstabView` (row/column header cells, value cells) and `charts/Chart.tsx` (axis group, legend and its items, series), and add the selected-part highlight to all three views, with a full-height highlight for table columns. Verify with component tests that query `[data-part]`.
- [x] 4.3 Implement `hitTest` in Canvas and two-step click selection (an unselected block selects first, and a double-click goes straight to the part). Verify with `reports.test.tsx` (spec: "Two clicks to a column", "Select a chart's legend").

## 5. Direct drops (field bar removal)

- [x] 5.1 Remove `FieldBar`/`ZoneChips` from Canvas and the `DropZone` chip component, keeping `FieldPicker`, `readDrag` and `useFlash`. Verify that typecheck and lint pass and the spec scenario "No field strip" passes in `reports.test.tsx`.
- [x] 5.2 Route field drags through `hitTest`. For tables, edge thirds produce the full-height 4px insertion bar and the middle third produces the "Replace <label>" overlay. Charts map axis/legend/plot, and crosstabs map the row band, column band and data area. Refusals show in a pill at the pointer. Verify with `reports.test.tsx` drop tests for insert, replace, chart axis replace and the crosstab refusal.
- [x] 5.3 Add empty-role drop pads: Axis/Legend pads on an unconfigured chart, and row/column bands on an empty crosstab. Verify that a component test drops onto each pad on an empty block.

## 6. Header drag and resize

- [x] 6.1 Add the column resize handle (pointer capture, 40–1000px clamp, preview while dragging, one dispatch on release) and double-click to fit (clears the width). Verify with `reports.test.tsx`: drag widens the column, Ctrl+Z restores it, and double-click clears it.
- [x] 6.2 Add header reorder for the selected table, using a 4px threshold and the shared insertion bar, with a drop outside the block removing the column. Verify with `reports.test.tsx` (spec: "Reorder by dragging a header", "Drag a header off the table").

## 7. Properties

- [x] 7.1 Add a breadcrumb row to Properties (Report › block › part, each step clickable), with the body switching between Report, Block and Part panels. Verify with `reports.test.tsx` (spec: "Breadcrumb up to the block").
- [x] 7.2 Give `BlockProperties` a Fields section per role, with reorder, remove and `FieldPicker` "Add field" to replace the chips' keyboard path. Verify that a keyboard-only test adds, reorders and removes a table column.
- [x] 7.3 Add `PartProperties` for table columns: header text, width + Fit, sort, aggregation (the existing control), format with sub-fields, and alignment. For chart/crosstab parts, offer sort and aggregation. Verify with `reports.test.tsx` (spec: "Column properties", "Choose an aggregation after dropping", "Percent format", "Header text cleared").

## 8. Outline tree and keys

- [x] 8.1 Turn the Outline pane into an ARIA tree of blocks › `blockParts`, synced with the selection both ways. Arrow keys navigate, Enter selects, Delete removes and Alt+Up/Down reorders. Verify with `reports.test.tsx` (spec: "Outline follows the canvas", "Reorder from the keyboard").
- [x] 8.2 Add part-aware canvas keys: Delete removes the part and selects its block, Left/Right move to the sibling part, Alt+Left/Right reorder, and Escape climbs a level. Verify with `reports.test.tsx` (spec: "Remove a selected column", "Escape climbs the selection") and the existing editing-key tests.

## 9. Integration

- [x] 9.1 Rewrite the `e2e/tests/using-reports.spec.ts` journeys that used the field bar, so they drag onto table edges and middles, reorder and resize headers, edit a column in Properties, save, and check Reading. Verify that `scripts/e2e.sh` passes.
- [x] 9.2 Run the full checks. Verify that `scripts/bun.sh run typecheck`, `scripts/bun.sh run lint` and `scripts/test.sh` pass, and that a report saved before this change opens and re-saves in the running stack (`docker compose up -d --build`).

## Workflow follow-up

- Archive the change after review with `/openspec-archive-change`.
