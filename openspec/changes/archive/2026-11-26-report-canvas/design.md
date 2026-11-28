# Design

## Context

report-builder shipped:
- `packages/shared/src/reports.ts`: the definition schemas. Blocks have `width: full|half|third`.
- `packages/report`: validation, `blockQueries`, drill, pivot and chart shaping.
- Web components: `TableView`, `CrosstabView`, `Chart`, `BlockBody` (data states), `DropZone`/`FieldPicker`, `FilterZone`, and an edit reducer (`edit.ts`: `refuseDrop`, `addToZone`, `removeFromZone`, `moveInZone`, `setChartType`).
- Pages: `ReportBuilderPage` (a vertical list of block cards with drop zones) and `ReportViewPage` (a responsive 6-column grid).
- The reports API validates the definition with the shared schema plus `validateReport`.

All the data behaviour stays: prompts, drill, totals, caching, refresh, revisions and the unsaved-changes guard. This change is about layout and editing.

## Goals / Non-Goals

**Goals:**
- A document-style editor:
  - drag out of the tree to create a table;
  - drag onto blocks to extend them where the pointer is;
  - move and resize blocks freely;
  - Turn into, a context menu, a properties panel, undo/redo.
- Per-report layout: free-form snapped (default), free-form unsnapped, or a 12-column grid.
- The viewer is WYSIWYG with the editor, with a sensible narrow-screen fallback.
- Old definitions keep working without a database migration.

**Non-Goals:**
- Several report tabs per document, free text cells, images, or sections/breaks (later).
- Formula/variable editor, conditional formatting, a page-setup/print layout.
- Multi-select of blocks and grouping.
- Collaborative editing (revisions still guard concurrent saves).

## Decisions

### D1. Definition shape and legacy conversion
- **Report layout:** `ReportLayoutSchema = { mode: "free" | "grid" (default "free"), snap: boolean (default true) }`, with `layout` defaulting on `ReportDefinitionSchema`.
- **Block layout:** `BlockLayoutSchema = { x, y, w, h }`, all integers ≥ 0. The units depend on the mode:
  - Free: pixels on a page `PAGE_WIDTH = 1120`. `x + w ≤ 1120`, `w ≥ 64`, `h ≥ 64`, `y ≤ 20000`, `h ≤ 4000` (see D10.2).
  - Grid: x and w in columns (`x + w ≤ 12`, `w ≥ 1`); y and h in 40px row units (`h ≥ 2`).
  - Bounds are checked in `validateReport` (code `layout_bounds`) rather than in zod, because they depend on the mode.
- **`width` → `layout`:** `width` leaves the block schemas. `ReportDefinitionSchema` gets a `z.preprocess` step that converts input in which any block lacks `layout`:
  - `flowLayout(blocks)` places blocks left to right in order, wrapping rows.
  - Widths: full 1120, half 552, third 362, with 16px gaps. Height is 360, or 120 for blocks with no fields.
  - The legacy `width` value (default full) sets the size. Stored jsonb, the smoke script and older clients keep working, and the next save writes the new shape.
  - No SQL migration: rewriting jsonb in SQL would duplicate this logic.
- **Blocks:** min 0 (was 1). `defaultDefinition()` returns `{ filters: [], layout: free/snap, blocks: [] }`.
- **Order:** the block array order is z-order, last on top. Reading order for stacking and screen readers is `readingOrder(blocks)`: sorted by y then x.

### D2. Pure layout helpers (`packages/report/src/layout.ts`)
- **Snapping:** `snap(v, on) = on ? round(v/8)*8 : round(v)`.
- **`clampFree` / `clampGrid`:** keep a rect inside the page and above its minimum size.
- **`guides(rect, others, tol = 4)`:** the vertical and horizontal lines where the moving rect's left, centre or right (top, middle or bottom) line up with another block's. The rect snaps to a guide when within tolerance (only with snap on).
- **`toGrid(rects)` / `toFree(rects)`:**
  - To grid: `x = round(x/1120*12)`, `w = max(1, round(w/1120*12))` clamped; `y` and `h` in 40px units.
  - To free: the inverse, on the 1120 page with 16px gutters accounted.
- **`placeNew(blocks, at?, size)`:** at the drop point when given (snapped and clamped). Otherwise below the lowest block (the toolbar "Add" buttons).
- **Sizes for new blocks:** table 480×240 (4 columns × 6 rows in grid); chart 520×320; crosstab 560×280.

### D3. Drop targeting (`packages/report/src/targets.ts` + DOM regions)
Each rendered block exposes drop regions in the editor through data attributes on wrapper elements. The pure part maps (block, region, index, field) → `{ ok: Block } | { refused: message }`, reusing `refuseDrop`/`addToZone` (moved from web `edit.ts` into `packages/report` so it is unit-tested once).
- **Table:**
  - Header cells are split in half. The pointer's x gives an insertion index (0..n), shown as a 2px marker.
  - Dropping on the body appends.
  - Measures and dimensions both allowed; a duplicate is refused ("already in this table").
- **Chart:**
  - The x-axis/category strip (bottom 36px) → category.
  - The legend strip (right/bottom legend area) → series.
  - Anywhere else → values for a measure, or category (if empty) then series for a dimension.
  - Pie rules apply, through `refuseDrop`.
- **Crosstab:**
  - The column-header strip → columns, at the index under the pointer.
  - The row-header strip → rows, at the index.
  - The body → values for measures. A dimension dropped on the body goes to rows.
- **Canvas background:** a new table at the pointer (D2), with the field. A measure alone makes a one-column table.
- **Incomplete placeholders:** a placeholder block (no fields yet) shows its role strips as labelled boxes ("Drop a dimension for the axis", …) so the targets are discoverable.

**Mechanism:** HTML5 drag-and-drop with the existing `application/x-quackui-field` payload, so tree drags and e2e `dragTo` work unchanged.
- `dragover` on a region computes the target and shows the marker or highlight. The refusal reason shows in a small tooltip while hovering.
- `drop` dispatches the change, or flashes the refusal for 4s.

### D4. Moving and resizing
- **Pointer handling:** pointer events on the selected block's frame. Moves start from a title-bar grip (the block's header row) or any border; there are 8 resize handles.
- **During a drag:** a live `transform` preview plus guides. On pointerup there is one `layout` action, which is one history entry. Escape during a drag cancels it.
- **Grid mode:** previews snap to column/row cells; the snap toggle is hidden.
- **Overlap:** allowed in free-form. Bring to front / send to back reorders the array.
- **Keyboard:** with the frame focused, arrow keys move by the snap step (8) or 1, and Shift multiplies by 10. Alt+arrows resize.

### D5. Turn into (`packages/report/src/turn.ts`)
`turnInto(block, type, chart?, fields) → { block, dropped: string[] }`:
- Take the dimensions in display order (table columns, then rows/columns or category/series) and the measures.
- **Table:** `columns = dims ++ measures`.
- **Crosstab:**
  - From a chart: rows = category, columns = series.
  - Otherwise, from a table: rows = all dims, columns = [].
  - values = measures; totals default on.
- **Chart:**
  - category = dims[0], series = dims[1] (only if exactly one measure, not pie), and the remaining dims are dropped.
  - measures = all measures (pie: the first one).
  - A series drops the extra measures.
- Sorts on fields that aren't shown are removed. Measure filters on measures that aren't kept are removed. A crosstab target drops measure filters, since crosstabs take none.
- `limit` survives only where it's allowed.
- `id`, `title`, `layout` and dimension filters are kept.
- The builder shows "Left out: …" for 6s when `dropped` isn't empty.

### D6. Editor state and history
- **Reducer:** stays (`reduce(def, action)`), extended with actions:
  - `place` (add block with layout and fields), `layout` (block rect), `turn`, `front`/`back`, `duplicate`;
  - `reportLayout` (mode/snap, converting all rects), `insertColumn`, `drop` (target result).
- **History wrapper `useHistory(reducer, initial)`:**
  - Holds `past[] / present / future[]` (cap 100).
  - Every dispatch except `select` pushes `present` to past.
  - Title/description typing coalesces into one step per field per 1s burst.
- **Selection:** UI state (selected block id, selected table column), not part of the definition.
- **Unchanged:** dirty tracking (JSON compare with the saved snapshot), save with the submitted snapshot, the stale dialog and the blocker all carry over from report-builder.

### D7. Editor layout and properties panel
- **Grid:** three columns: tree (260px, collapsible), canvas (scrolls both ways), properties (300px, shows the report's properties when nothing is selected).
- **Toolbar above the canvas:**
  - name and description;
  - Undo/Redo;
  - Layout selector (Free-form / Grid) and the Snap toggle;
  - Add ▾ (Table, Chart, Crosstab: an empty placeholder below the content);
  - View report, Save.
- **Report filter bar:** stays above the canvas.
- **Properties panel:**
  - Block: title; type with a Turn into select; chart type.
  - Fields by role: the existing `DropZone` components, so keyboard-only users can build everything.
  - Sort and top N; totals; block filters (`FilterZone`).
  - Position: x/y/w/h numeric inputs.
  - Actions: duplicate, delete.
- **Context menu:** right-click, or Shift+F10 / the menu key on a focused block. Items: Turn into ▸, Sort ▸ (on a table column: ascending/descending/none), Remove column, Duplicate, Bring to front, Send to back, Delete.
  - Built in-house: a `role="menu"` positioned at the pointer, with arrow-key navigation and Escape to close.
- **Canvas look:**
  - A white page (1120 wide in free mode) on a stone background, with a dotted 8px pattern when snap is on.
  - Selected blocks get a duck-coloured outline and handles.
  - Blocks render live data through `BlockBody` in builder mode (debounced 400ms as now).

### D8. Viewer
- **`ReportLayoutView`** renders a definition read-only.
- **Free mode:** a relative container 1120px wide (`overflow-x: auto` wrapper), with each block absolutely positioned at its rect and internal scroll.
- **Grid mode:** a CSS grid with 12 columns and 40px rows (`grid-column: x+1 / span w`, `grid-row: y+1 / span h`).
- **Below 768px (`matchMedia`):** both modes render a single column in `readingOrder`, each block at its own height (min 240px).
- **Empty:** a report with no blocks shows "This report has no blocks yet" (with Edit for editors).
- **Builder canvas:** uses the same positioning component in edit mode, so placement can't drift between editor and viewer.

### D9. Accessibility
- Every block frame is focusable, with an accessible name (its title and type) and `aria-roledescription="report block"`.
- The keyboard can select, move, resize, open the context menu and Turn into.
- Building without a mouse goes through the toolbar Add and the properties-panel pickers.
- Drop markers are visual only; the outcome is announced through a polite live region ("Year added to table Sales by category").

### D10. Review refinements (folded in from the Codex proposal review)
1. **Drag identity during hover.** `dataTransfer` can't be read during `dragover`. `FieldTree` therefore gets `onDragStart(ref)`/`onDragEnd()` props, and the builder keeps `activeField` in state from dragstart to dragend (cleared on drop and dragend). Hover targeting, markers and refusal tooltips use `activeField`. `drop` reads the payload, falling back to `activeField`. E2E covers a real drag.
2. **One grid geometry.**
   - Gutter `G = 16`, column `C = (1120 − 11·G)/12 = 78.67`, pitch `P = C + G`. A row is 40px, with a free height of `rows·40 − G`.
   - Grid→free: `x = round(col·P)`, `w = round(span·P − G)`, `y = row·40`, `h = rows·40 − G`.
   - Free→grid: `col = clamp(round(x/P))`, `span = max(1, round((w + G)/P))`, `row = round(y/40)`, `rows = max(2, round((h + G)/40))`, clamped to 12 columns.
   - Free minimums are 64×64 so any grid block converts back. Grid minimum is 1 column × 2 rows.
   - **Grid mode never overlaps.** After a conversion, move or resize in grid mode, `compact` walks blocks in reading order and pushes any overlapping block down below the ones already placed. Free mode allows overlap.
   - Round trips may shift positions by up to one pitch. Tests use exact fixtures for both directions and for compaction.
3. **Legacy and mixed definitions.**
   - Normalisation runs only on blocks without `layout`.
   - If **no** block has a layout (a legacy definition), all are flowed with their `width` as in D1, and `layout` defaults to free/snap.
   - If **some** blocks lack layout (mixed or hand-written), the ones with a layout keep it and each missing one is placed with `placeNew` in the report's mode.
   - `width` is ignored whenever `layout` is present. Normalisation is idempotent: a normalised definition is returned unchanged.
   - There are no external clients yet, so an old client overwriting positions with `width` is accepted as a known limit.
   - Tests cover stored legacy jsonb inserted directly in Postgres and read through the API, a mixed definition, and idempotence.
4. **Turn into and filters.**
   - Dimension filters are always kept.
   - A measure filter is kept only when the target type accepts measure filters (table, chart) and its measure is still shown. Otherwise it is removed.
   - Top N is kept only where it is allowed.
   - Everything removed is reported: "Left out: Net amount; filter on Net amount; top 5".
   - The spec says the block keeps "the filters and settings the new type allows".
5. **Deterministic conversion matrix.**
   - The source order is: table columns as they are; crosstab rows, columns, values; chart category, series, values. `dims` and `measures` keep that order.
   - → table: `columns` = the source order. A table→table conversion is a no-op.
   - → crosstab: from a chart, rows = [category], columns = [series]. Otherwise rows = dims, columns = []. Values = measures.
   - → chart (column/bar/line):
     - category = dims[0];
     - when dims.length ≥ 2, series = dims[1] and only measures[0] is kept (the series wins over extra measures, matching the existing chart rule);
     - otherwise all measures;
     - dims beyond the second are left out.
   - → pie: category = dims[0], no series, measures[0].
   - chart→chart keeps fields and only changes the type (pie rules apply).
6. **Persistent drop targets.**
   - In the editor every block frame has a **field bar** above its data, independent of query state (loading, error, waiting, incomplete). It lists the block's roles as chips:
     - table: Columns;
     - chart: Axis · Legend · Values;
     - crosstab: Rows · Columns · Values.
   - The field bar is the canonical target: between-chip markers give insertion indices, and the chips can also be removed and dragged to reorder.
   - **Secondary targets** on rendered data:
     - A table's header cells map one-to-one to `block.columns` (index = column position, left/right half).
     - The data area of a chart or crosstab: a measure goes to values. A dimension goes to the chart's axis if empty, else the legend if allowed, else it is refused with the reason, and to the crosstab's rows.
   - **Precedence:** field bar, then header cell, then data area, then block frame (a block frame drop behaves like the data area).
   - Dropping on Axis or Legend when filled **replaces** the field, and the announcement says so ("Region replaced Category on the axis").
7. **History state.**
   - The history holds `{ def, name, description }`.
   - A reducer result equal to the current state (by reference or JSON) is not pushed. Refused drops or actions produce no entry.
   - Save keeps the history; dirty is still measured against the saved snapshot.
   - Reloading after a stale-revision conflict resets the history.
   - Tests cover undo across a save, metadata edits and reload.
8. **No stacking in the editor.**
   - The narrow-screen stack is viewer-only.
   - The editor always shows the page at real coordinates in a scroll container. Drop and pointer coordinates are computed from the page element's bounding rect, so scrolling is accounted for.
   - Under 1024px the editor shows a note that it works best on a wider screen.
9. **Boundaries.**
   - Deleting the last block is allowed (0 blocks).
   - Creating, duplicating or drop-creating a 21st block is refused with "A report holds at most 20 blocks", with no history entry.
   - Position/size inputs clamp to the page and the minimums.
   - The API answers 400 `invalid_report` with a `layout_bounds` problem (naming the block) for out-of-page rects.

## Risks / Trade-offs

- **HTML5 DnD gives coarse pointer data during `dragover`:** enough for column insertion and strip detection. Tests use synthetic events with `clientX`/`getBoundingClientRect` stubs, and e2e uses real drags.
- **Fixed block heights in free-form:** long tables scroll inside their frame rather than growing with their rows. Simpler and predictable; an "auto height" option can come later.
- **Overlap in free-form can hide content:** guides, front/back and Delete mitigate it. Grid mode exists for people who prefer order.
- **Converting on read changes `GET` output for old reports:** clients only ever see the new shape, which is acceptable as there are no external clients yet.
- **History holds whole definitions (≤ 100 × small JSON):** fine for memory.
