# Tasks

## 1. Engine

- [x] 1.1 `packages/shared`: `parseMeasureRef` also reads `<dimensionId>~<aggregation>` given the dimensions; add `dimensionMeasure` and `dimensionAggregations`. Verify with unit tests.
- [x] 1.2 `packages/query`: resolve aggregated dimension refs and validate their aggregation. Verify with tests for sum by brand, text dimension sum rejected, and plain dimension unchanged.
- [x] 1.3 `packages/report`: `FieldIndex` resolves aggregated dimension refs as measures that know their dimension. Verify with unit tests.

## 2. Editor

- [x] 2.1 Aggregation choices for dimensions and aggregated dimensions, with None only where the zone accepts dimensions; shown on the chip, in Properties and in the context menu. Verify with component tests for Sum, then None.
- [x] 2.2 Dropping a dimension onto Values adds it aggregated (Sum for numbers, Count distinct otherwise). Verify with a test.
- [x] 2.3 Lint, typecheck and `scripts/test.sh` pass.
