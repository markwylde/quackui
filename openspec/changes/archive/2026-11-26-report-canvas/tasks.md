# Tasks

## 1. Contract and pure logic

- [x] 1.1 Shared schemas:
  - `ReportLayoutSchema`, `BlockLayoutSchema` and `PAGE_WIDTH`, with the grid constants;
  - block `layout` replaces `width`, and blocks may number 0–20;
  - the `z.preprocess` that converts legacy definitions with `flowLayout`;
  - `defaultDefinition()` returns an empty free-form canvas;
  - tests for legacy conversion (full, then half and half, then third ×3), mixed definitions, idempotence and defaults.
- [x] 1.2 `packages/report/src/layout.ts`:
  - `snap`, `clampFree`/`clampGrid`, `guides`, `toGrid`/`toFree` (D10.2 geometry), `compact`, `placeNew`, `readingOrder` and default sizes;
  - `validateReport` adds `layout_bounds` per mode;
  - unit tests with exact conversion and compaction fixtures.
- [x] 1.3 Move `refuseDrop`/`addToZone`/`removeFromZone`/`moveInZone`/`setChartType` from web `edit.ts` into `packages/report/src/edit.ts`, and add `insertColumn(block, field, index)` and `dropOn(block, region, index, field, model)`. Unit tests cover table insert positions, field-bar roles, data-area fallbacks, axis/legend replacement, refusals and hierarchy top level.
- [x] 1.4 `packages/report/src/turn.ts`: `turnInto` with `dropped` reporting. Tests follow the D10.5 matrix: every pair among table, crosstab and chart (column/pie with a series), including order, sorts, limits, measure filters and the left-out report.
- [x] 1.5 API integration tests:
  - save/get round-trips layout;
  - legacy jsonb inserted directly in Postgres reads back laid out;
  - a `width`-only POST is converted;
  - an out-of-page block gives 400 `layout_bounds`.

  Smoke still passes unchanged.

## 2. Editor

- [x] 2.1 History:
  - `useHistory` over `{def, name, description}`: past/present/future, cap 100, coalesced typing, no entry for no-ops or refusals, reset on stale reload;
  - new reducer actions (`place`, `layout`, `turn`, `front`, `back`, `duplicate`, `reportLayout`, `insertColumn`, `drop`), with the 20-block limit;
  - unit tests.
- [x] 2.2 `LayoutSurface`: shared positioning for free (absolute on a 1120 page) and grid (CSS grid) modes. The narrow-screen stack is viewer-only; the editor always shows real coordinates.
- [x] 2.3 `Canvas`:
  - dropping on the background creates a table at the pointer;
  - block frames with select, move/resize (pointer events, snap, guides) and keyboard nudge/resize;
  - Delete, Escape and undo/redo shortcuts that ignore inputs;
  - a dotted grid when snap is on.
- [x] 2.4 Block drop targets:
  - the editor field bar per block (role chips with insertion markers, remove, drag to reorder);
  - table header insertion;
  - chart and crosstab data-area fallbacks;
  - `activeField` tracking from `FieldTree` drag start/end;
  - a refusal tooltip and flash;
  - a live-region announcement.
- [x] 2.5 Context menu: Turn into, Sort and Remove/Move column on table headers, Duplicate, Front/Back, Delete. Keyboard-operable.
- [x] 2.6 Properties panel: report properties (layout mode, snap) when nothing is selected. For a block: title, Turn into, chart type, fields by role (DropZones), sort, top N, totals, block filters, position/size inputs, duplicate/delete.
- [x] 2.7 Rewrite `ReportBuilderPage` as tree | canvas | properties, with a toolbar (name, description, undo/redo, layout, snap, Add ▾, View, Save). Keep the report filter bar, save/stale/blocker behaviour and the empty-canvas hint.
- [x] 2.8 `ReportViewPage` renders `LayoutSurface` (with prompts, drill and refresh unchanged) and the empty-report message.
- [x] 2.9 Web tests:
  - drag a field onto the empty canvas to make a table;
  - drop between columns inserts there;
  - chart and crosstab strips, and refusals;
  - Turn into, with the left-out note;
  - undo/redo of delete and move;
  - layout switch and snap off;
  - keyboard move;
  - viewer free and grid positioning and the narrow stack;
  - an old `width` report opens laid out.

## 3. Docs and end-to-end

- [x] 3.1 README Reports section (canvas editing, layouts, Turn into, shortcuts) and `packages/report/README.md` (layout, edit, turn).
- [x] 3.2 E2E: rewrite the editor test.
  - An editor drags Date calendar onto the empty canvas (a table appears) and drags Quantity onto the table (real DnD).
  - They add a chart by dragging Category onto empty space and turning it into a column chart, then drag Quantity on.
  - They build a crosstab via Turn into from a table, move a block, add the Year prompt and save.
  - The viewer and model-in-use tests stay.
- [x] 3.3 Full `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`, lint and typecheck.
