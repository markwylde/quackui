## Context

- A measure in the model is `{table, column | null, aggregation, additivity}`, with no expressions.
- Reports and queries name fields by string id, used in block zones, sorts, filters, drill and cache keys.
- `packages/query` resolves ids against the model (`spec.ts`); `packages/report.fieldIndex` gives labels to the editor and viewer.

## Goals / Non-Goals

**Goals**
- Choose a measure's aggregation per report without touching the model.
- Keep the change additive, so stored reports and API clients work unchanged.

**Non-Goals**
- Calculated measures or report variables.
- Changing the model's default.
- Aggregations beyond the six the model already supports.

## Decisions

**D1. A ref string, not a new object shape.**
- A measure is named `<measureId>~<aggregation>`.
- **Why a string:**
  - Every place that holds field ids keeps working, with only a wider length limit (D7): block zones, sorts, filters, drill state, run snapshots and query cache keys.
  - Two aggregations of the same measure become distinct fields for free.
- **Alternative considered:** `{id, aggregation}` objects in report fields. That would rewrite most of `packages/report` and need a migration of stored reports.
- **Parsing:** `parseMeasureRef(id)` splits on the last `~` only when the suffix is one of the six aggregations, and an exact model id always wins. Generated model ids contain no `~`. Hand-written ids might; see D6.

**D2. Resolution.**
- `resolveMeasure(model, ref)` returns a synthesised `Measure`: a copy of the base with `id = ref`, the new `aggregation` and the bracketed label.
- The planner and SQL generation then need no changes, and additivity is copied, so the semi-additive rule applies as before.
- Validation uses the existing column-type check from catalog validation (`sum`/`avg` need number; a null column needs `count`), moved to a shared `aggregationsFor(kind, hasColumn)`.

**D3. Canonical form.**
- Choosing the model's own aggregation stores the plain id. The UI helper `withAggregation(id, agg, model)` does this, so reports never accumulate redundant refs.
- The query layer also accepts `id~<default>` and labels it plainly, so a hand-written query cannot produce surprises.

**D4. UI.**
- **Measure chip:** gets a small caret button, "Aggregation of Net amount". It opens a menu radio list with the current aggregation checked.
- **Properties panel:** shows a compact select per measure row.
- **Context menu:** gets a "Aggregate by" submenu listing the measures of the block that was right-clicked.
- **Rename (`renameField`):** a pure edit in `packages/report/edit.ts` changes a field in every zone, sort and filter of a block, and is undoable through the existing history.
- **Field tree:** the hint ("Sum") remains the model's default.

**D5. Column kinds reach the editor.**
- A `Measure` carries no physical type, and `fieldIndex` labels every measure `"number"`.
- The editor already loads the model's source catalogs for the field tree hints. From them it derives each measure column's kind (`measureColumnKind(model, catalogs)`) and passes the kinds to `fieldIndex(model, kinds?)`.
  - `min` and `max` refs take the column's kind, so filters on them use dates and text correctly.
  - Every other aggregation is `"number"`.
- Without the catalogs, the menu offers only Count, Count distinct, Min and Max for non-count measures, plus Sum and Average when the model's own aggregation is Sum or Average, which proves the column is numeric.
- The server-side query validation stays authoritative.

**D6. Collisions.**
- Changing a measure to an aggregation the block already has is refused: the menu item is disabled with "Already in this block". The block and the undo history are unchanged.
- The same measure can appear twice once one copy has another aggregation. The editor sets it to Max, then drops it again, and the plain id is free.
- If the model has a measure whose id equals `base~agg`, the exact id wins, and that override is not offered for `base`.

**D7. Reference length.**
- The field id limit grows from 300 to 320 in the query and report schemas, so a 300-character model id plus `~count_distinct` still fits.

**D8. Filters and pickers.**
- `FieldPicker` and `resolveField` accept refs. A block's filter picker lists every ref in the block, so `net` and `net~avg` can each carry their own filter.

## Risks / Trade-offs

- **Stale ref when the model changes a measure's column type:** validation already flags unknown or invalid fields as needing review, and the same problem lists it.
- **Weak averages:** an average of a semi-additive measure without its date gives a per-row average at the latest snapshot, which is usually what people want. This is documented in the spec scenario.
