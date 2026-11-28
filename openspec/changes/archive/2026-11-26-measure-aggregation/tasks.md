## 1. Shared and query

- [x] 1.1 `packages/shared`:
  - Add `parseMeasureRef`, `measureRef` (null on a collision), `AGGREGATION_LABEL` and `aggregationsFor(kind, hasColumn)`.
  - Raise the field id limit to 320.
  - Tests: parsing, exact-id precedence, collisions, the length boundary.
- [x] 1.2 `packages/query`: resolve refs in spec validation into synthesised measures; validate combos; labels and kinds; tests (avg, two aggs side by side, invalid combos, semi-additive avg, plain-label default, crosstab totals with avg and count_distinct)
- [x] 1.3 `packages/catalog`: use `aggregationsFor` in model validation (no behaviour change)

## 2. Reports

- [x] 2.1 `packages/report`:
  - `fieldIndex(model, kinds?)` resolves refs; validation names bad refs.
  - `setAggregation` edit: carries sorts and filters, and refuses a collision.
  - Tests, including that Turn into keeps refs.
- [x] 2.2 Web:
  - Derive measure column kinds from the source catalogs.
  - Aggregation menu on measure chips, select in Properties, "Aggregate by" in the context menu.
  - Store the plain id for the default; disable collisions.
  - Filter pickers list refs.
- [x] 2.3 Web tests: choose Average, back to Sum, sort follows, Count only for row counts, collision disabled, a filter on a ref

## 3. Verify

- [x] 3.1 API integration test: a report with `~avg` runs and its snapshot labels match
- [x] 3.2 e2e: drop Net amount, choose Average, header and values update, survives save and the viewer
- [x] 3.3 Lint, typecheck, `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`
