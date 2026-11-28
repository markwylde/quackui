# Proposal

## Why

The report builder works, but it doesn't feel like a document editor. Today you add a block by type, then fill its drop zones. Users expect to drag a field from the tree out onto the document, and a table appears where you dropped it. You then shape the document by dragging more fields onto the table and moving blocks around the page. The data side (models, query engine, prompts, drill, totals) is solid and stays. This change replaces how reports are laid out and edited.

## What Changes

- **Document canvas editor** (replaces the zone-based builder at `/reports/:id/edit`):
  - The model's field tree is on the left, a page canvas in the middle and a properties panel on the right.
  - Dragging a field onto empty canvas space creates a table at the drop point. A hierarchy adds its top level.
  - Dragging a field onto a table inserts a column where it is dropped, with an insertion marker.
  - Dragging onto a chart or crosstab adds the field to the role under the pointer: axis/legend/values, or rows/columns/values. Fields that don't fit are refused with an explanation.
  - Blocks are selected by clicking, then moved and resized with the mouse or keyboard.
  - A block can be removed, duplicated or brought to the front/back.
  - **Turn into** converts a block between table, crosstab and the four chart types, keeping its fields where they fit.
  - A right-click context menu covers block actions and column actions (sort, remove, move).
  - The properties panel holds the title, type, fields by role (with the keyboard-accessible Add pickers), sort, top N, totals, block filters and position/size.
  - Undo/redo (buttons and Ctrl+Z / Ctrl+Shift+Z). Delete removes the selected block. Arrow keys nudge it.
  - The report filter bar, prompts, live data while editing, save with revision and the unsaved-changes guard stay as they are.
- **Layout per report**, chosen in the editor toolbar:
  - _Free-form_ (default): blocks are placed anywhere on a fixed-width page, snapping to an 8px grid, with alignment guides. Snapping can be switched off.
  - _Grid_: blocks sit on a 12-column grid and reflow on narrow screens.
  - Switching between modes converts the positions.
- **Viewer renders the saved layout** (WYSIWYG). On narrow screens a free-form page scrolls sideways, and below 768px blocks stack in reading order. A report with no blocks says so.
- **Definition contract:**
  - `ReportDefinition` gains `layout: { mode: "free" | "grid", snap: boolean }`.
  - Each block's `width` (full/half/third) is replaced by `layout: { x, y, w, h }`.
  - A report may now have 0–20 blocks, so a new report starts as an empty canvas.
  - Existing definitions, stored or sent without layout, are converted on read by flowing their blocks in order with their old widths. **BREAKING** only for the `width` field, which is still accepted on input but no longer returned.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `reports`: report storage (block count and layout), the report builder (canvas editing in place of add-by-type and drop zones), drop behaviour (canvas, table, chart and crosstab drops, plus the properties-panel pickers), and the reports screens (a new report starts empty; the viewer renders the layout). New requirements cover layout modes, Turn into, and editor keyboard/undo.

## Impact

- `packages/shared/src/reports.ts`:
  - layout schemas, the legacy `width` conversion and `min(0)` blocks;
  - `defaultDefinition()` returns an empty canvas.
- `packages/report`: pure helpers.
  - Layout: snapping, guides, mode conversion, reading order and new-block placement.
  - Drop targeting (which role a drop on a block means).
  - Turn-into conversions.
- `apps/web`:
  - New `components/report/canvas/` (Canvas, BlockFrame, PropertiesPanel, ContextMenu, history).
  - `ReportBuilderPage` rewritten.
  - `ReportViewPage` renders the layout; `BlockView` stays.
  - Zone UI reused inside the properties panel.
- `apps/api`: no route changes. Validation already uses the shared schemas, so layout bounds are checked on save. No database migration: definitions are jsonb and are converted on read, then saved in the new shape.
- Tests: shared/report unit tests, web canvas tests (drop to create, insert column, turn into, undo, layout modes, viewer layout), and an updated reports e2e that builds the report by dragging onto the canvas.
