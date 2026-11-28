# Proposal

## Why

Editing a block today goes through a strip of field chips (COLUMNS, Axis/Legend/Values, Rows/Columns/Values) sitting above its data. It duplicates what the block already shows, eats vertical space, and makes the block feel like a form rather than the thing you are building. Desktop report builders let you work on the block itself: fields slot in where you drop them, headers drag to reorder and resize, and clicking a column or chart part selects it so its settings show in Properties. QuackUI should work that way.

## What Changes

- **BREAKING (builder UI)**: Remove the field bar from every block type. Blocks show only their title row and their data in Editing.
- Tables:
  - While a field is dragged over a table, a thick insertion bar runs the full height of the table at the nearest column edge. Over the middle of a column, the drop target becomes "Replace <column>" instead.
  - Headers can be dragged to reorder.
  - A header's right edge can be dragged to resize the column. Double-clicking that edge fits the column to its content.
  - Dragging a header off the table removes the column.
- Charts: the axis, the legend and each series are hit targets. A drop on the axis or legend replaces that role's field, a drop on the plot adds a value, and clicking a part selects it.
- Crosstabs: the row-header band and column-header band are drop targets with the same thick insertion bar. The data area adds a value, and clicking a header or value selects that field.
- **Selection becomes a path: Report › Block › Part.**
  - The first click on a block selects the block. A further click on a column or part inside the selected block selects that part.
  - Escape moves up one level.
  - Delete removes the selected part, or the block when no part is selected.
- Properties:
  - The panel shows a clickable breadcrumb of the selection.
  - A selected table column offers header text, width, sort, aggregation (measures and aggregated dimensions), number/date format and alignment.
  - A selected chart or crosstab part offers its sort and aggregation.
  - A selected block keeps a per-role field list with reorder, remove and a keyboard "Add field" menu.
- Outline: the Outline pane becomes a tree of blocks and their parts, kept in sync with the selection. It is also the keyboard path for all of the above:
  - arrows move through the tree;
  - Enter selects;
  - Delete removes;
  - Alt+Arrow reorders.
- **Storage:** table columns change from field ids to column objects: `{ field, label?, width?, format?, align? }`. Saved reports that hold bare field ids still load, and each id is read as `{ field }`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `reports`: changes to these requirements:
  - **Report storage**: table column settings.
  - **Table blocks**: header text, width, format and alignment are used in Editing and Reading.
  - **Report builder**: part selection, breadcrumb, Outline tree.
  - **Drop zones**: replaced by direct drops on blocks, with no field bar.
  - **Builder editing keys**: part-level Delete and Escape.
  - **Measure aggregation in reports**: aggregation is changed from the selected part, not a chip.
  - **New requirements:** column reorder/resize, and per-column formatting.

## Impact

- `packages/shared/src/reports.ts`: `TableBlockSchema.columns` becomes an array of column objects. `normalizeDefinition` upgrades bare ids. New `ColumnFormat` schema.
- `packages/report`: `edit.ts`, `queries.ts`, `fields.ts`, `drill.ts`, `turn.ts`, `chart.ts` and `pivot.ts` read `column.field` instead of the bare id. New edit actions: replace column, move column to index, set column props. Turn into carries labels across when it can.
- `apps/web/src/components/report/canvas/Canvas.tsx`:
  - remove `FieldBar`/`ZoneChips`;
  - new hit-testing for table columns, chart parts and crosstab bands;
  - insertion and replace markers;
  - header drag and resize.
- `TableView.tsx`, `CrosstabView.tsx` and `charts/Chart.tsx`: expose part hit targets and selected-part styling. Tables apply width, label, format and alignment.
- `canvas/Properties.tsx`: breadcrumb and part panels.
- `documents/ReportEditing.tsx`: selection state becomes `{ blockId, part? }`. The Outline becomes a tree.
- `DropZone.tsx`: `DropZone` chips are retired. `FieldPicker`/`readDrag` stay.
- Tests:
  - unit tests in `packages/report` and `packages/shared` (migration);
  - web component tests;
  - Playwright journeys that used the field bar.
- No API, database migration or query-engine changes. Definitions are stored as JSON and validated by the shared schema.
