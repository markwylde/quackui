# Design

## Context

See proposal.md for the motivation. Here is where things stand today:

- `Canvas.tsx` renders every block as frame → `FieldBar` (one `ZoneChips` per role) → body.
  - Field drops already resolve through the pure `dropOn(block, DropTarget, field)` in `packages/report/src/edit.ts`. `DropTarget` is `{kind:"zone", zone, index?} | {kind:"data"}`.
  - Table header drops already hit-test `th[data-field]` to compute an insert index. The marker is a 2px line, and it only appears over the header.
- Selection is `selected: string | null` (a block id) in `ReportEditing.tsx`. The Outline pane is a flat list of blocks.
- `TableBlock.columns` is `string[]` of field ids (with `~aggregation` refs). Sort is `block.sort` and aggregation lives in the ref, so neither needs to move.
- `normalizeDefinition` in `packages/shared/src/layout.ts` already upgrades legacy definitions before zod parsing.
- Every edit goes through the history reducer (`canvas/history.ts`), so any new action becomes undoable for free.

## Goals / Non-Goals

**Goals:**
- One hit-testing model shared by field drops, header drags and clicks, for every block type.
- Keep all block mutations pure in `packages/report`, so they are unit-testable and stay consistent with Turn into, drill and validation.
- Keep stored reports backwards compatible with no data migration.

**Non-Goals:**
- Per-column settings for charts and crosstabs (labels, widths, formats). Their parts get selection, sort and aggregation only.
- Fonts, colours, borders, conditional formatting, breaks and sections.
- Resizing crosstab columns.
- Changing how drill, filters or the report filter bar accept drops.

## Decisions

### D1. Table column objects with read-time upgrade
`TableBlockSchema.columns` becomes `z.array(TableColumnSchema)`, defined as:
- `field`: the field id;
- `label?`: string ≤ 200, trimmed, empty → absent;
- `width?`: int 40–1000;
- `format?`: `ColumnFormatSchema`;
- `align?`: `"left" | "center" | "right"`.

`normalizeDefinition` maps any string entry to `{ field }`, so old rows in Postgres and old API clients keep working. The next save writes objects.

`ColumnFormatSchema` is a discriminated union:
- `{kind:"number", decimals, thousands}`
- `{kind:"percent", decimals}`
- `{kind:"date", unit:"day"|"month"|"year"}`

An absent format means Automatic.

*Alternative considered:* a parallel `columnSettings: Record<fieldId, …>` map. It was rejected because the same field can appear twice (different aggregations) and because renaming a ref on an aggregation change would orphan its settings.

Most of `packages/report` only needs field ids. A helper `tableFields(block)` returns `block.columns.map(c => c.field)`, and `zoneIds(block, "columns")` returns those ids, so `queries.ts`, `fields.ts` and `pivot.ts` change very little. Writers (`addToZone`, `moveToIndex`, `removeFromZone`, `setAggregation`, drill swap) operate on column objects. Changing a column's aggregation keeps its other settings. Swapping a field during drill keeps the settings too.

### D2. Selection is a path
```
type Part =
  | { kind: "column"; field: string }                        // table
  | { kind: "axis" } | { kind: "legend" }                    // chart
  | { kind: "value"; field: string }                         // chart series / crosstab value
  | { kind: "row" | "crossColumn"; field: string }           // crosstab
type Selection = { blockId: string; part?: Part } | null
```

- Parts are addressed by field, not index, so reorders don't move the selection. Duplicate fields in one table are impossible, because `refuseDrop` already rejects them.
- When an edit removes the field, the selection falls back to the block, in the same effect that clears a missing block today.
- `Selection` lives in `ReportEditing.tsx` and is passed down through `CanvasApi.select(sel)`. The Properties pane, the Outline and the contextual ribbon all read it.
- Selection is not part of undo history.

### D3. Hit-testing: views tag their parts, Canvas decides
Views stay presentational. `TableView`, `CrosstabView` and `Chart` add `data-part` / `data-field` attributes to:
- table `th` and `td` (`column`);
- crosstab row-header and column-header cells (`row` / `crossColumn`) and value cells (`value`);
- chart axis group, legend and series marks (`axis`, `legend`, `value`).

A single `hitTest(blockEl, clientX, clientY)` in Canvas resolves a pointer to `{ part, rect, zone, index, third }`:
- `elementFromPoint` → closest `[data-part]`;
- for columns, the column rect is taken from its `th`, so body cells resolve to the same column;
- `third` (left/middle/right) is derived from the rect.

Clicks, field drags and header drags all use this function.

### D4. Drop targets extend `DropTarget`
`DropTarget` gains `{kind:"replace", zone, field}`. `dropOn` handles it by swapping the field in place:
- For tables, it keeps the column's `width` and `align` and drops `label` and `format`, because those belong to the old field's meaning.
- For the chart axis and legend, today's `zone` drop already replaces, so the axis and legend map to `{kind:"zone", zone:"category"|"series"}`.

The chart plot and crosstab data area map to `{kind:"data"}` as they do now.

The marker is computed from `hitTest`:
- **Insertion bar:** 4px, duck-600, spanning the body's full scroll height, positioned at the column edge and divided by `api.scale`.
- **Replace:** a translucent duck overlay on the column rect, with a pill reading "Replace <label>".
- **Refusals:** a pill at the pointer, replacing today's bottom-of-block message.

### D5. Header drag and resize with pointer events, not HTML5 DnD
Field drags from the tree use HTML5 drag-and-drop (`FIELD_MIME`) and stay that way. Header reorder and resize use pointer capture, like block move/resize does in Canvas, which gives precise control at any canvas scale and no ghost image.

- **Resize handle:** an 6px-wide hit zone on each `th`'s right edge, shown only in Editing. While dragging, the width is previewed locally; one `block` action is dispatched on pointerup.
- **Reorder:** starts after 4px of movement on a header of the selected block. It reuses the insertion-bar marker. On release over the table it does `moveToIndex`; outside the block rect it does `removeFromZone`.
- **Click vs drag:** a pointerup with no movement past the threshold counts as a click, which selects the part (D2).

### D6. Rendering column settings
- **Widths:** `TableView` renders `<colgroup>` with widths and switches to `table-layout: fixed` when any column has a width. Unset columns get `auto`.
- **Formats:** `formatValue` gains an optional `ColumnFormat`. Number and percent formats use `Intl.NumberFormat` with explicit decimals. Date formats operate on the ISO date strings the API returns.
- **Header text:** a header shows `label ?? fieldLabel(ref)`.
- **Alignment:** an explicit `align` overrides the existing numeric right-align.

`TableView` is shared by Editing and Reading, so both get the settings with no extra work.

### D7. Properties and Outline
- **Breadcrumb:** `Properties.tsx` gets a `Breadcrumb` row. Its body switches on selection depth: `ReportProperties` / `BlockProperties` (today's panels) / `PartProperties`.
- **Role list:** `BlockProperties` keeps today's per-role lists as the keyboard path. These are the "Fields" section with `FieldPicker`, reorder buttons and remove, and they absorb what `DropZone`'s chips did. `DropZone` the component is deleted. `FieldPicker`, `readDrag` and `useFlash` stay.
- **Column panel:** `PartProperties` for a table column has:
  - Header text input (commit on blur/Enter);
  - Width number input with a "Fit" button;
  - Sort select (none/asc/desc, written into `block.sort`);
  - the existing aggregation control (`aggregation.tsx`);
  - Format select with decimals/thousands sub-fields;
  - Alignment segmented control.
- **Outline:** becomes an ARIA `tree` (`role="tree"`/`treeitem`, `aria-expanded`, roving tabindex). Its children come from a shared `blockParts(block)` in `packages/report`, which returns the `Part[]` in display order and is also used for Left/Right part navigation on the canvas.

### D8. Keys
The canvas `onKey` handler branches on `selection.part`, as listed in the spec. Alt+Arrow reorders through `moveInZone`. Delete calls `removeFromZone` and then selects the block. Escape climbs one level. Inputs are already excluded.

## Risks / Trade-offs

- **Schema change touches many readers.** → Funnel reads through `tableFields()` / `zoneIds()`, and let TypeScript strict mode find every `block.columns` use. A shared unit test round-trips a legacy definition through `normalizeDefinition` and the schema.
- **Losing the field bar removes the only always-visible list of roles on charts and crosstabs.** → Empty roles render placeholder hit areas inside the block: an "Axis" and "Legend" drop pad on an unconfigured chart, and "Drop rows here" / "Drop columns here" bands on a crosstab. Selecting the block shows the full role list in Properties.
- **Two-click selection may feel slow for quick column edits.** → It keeps block moves safe. A double-click on an unselected block's column selects the column directly.
- **Fixed table layout with partial widths can squeeze unset columns.** → Unset columns get a 80px minimum in fixed mode. The table scrolls sideways rather than squeezing further.
- **Chart hit targets depend on the chart library's DOM.** → Tag our own wrappers (legend container, axis group, series via the library's `className` hooks). If a series can't be tagged, the value part is still selectable from the legend item and the Outline.
- **Playwright journeys use the field bar's labelled sections.** → Rewrite them against `data-part` targets and the Outline. This is listed in tasks.

## Migration Plan

- No database migration. Definitions are JSON and are upgraded at read time by `normalizeDefinition`.
- An older web build cannot read objects saved by the new one. That's acceptable, because the API and web ship together in one image.
- Rollback means redeploying the previous image. Reports saved meanwhile would fail validation on the old build, so ship forward-only.
