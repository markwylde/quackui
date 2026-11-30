# Tasks

## 1. Query engine

- [x] 1.1 Add the shared number-string rule; verify with unit tests of accepted and refused strings
- [x] 1.2 Accept number strings in query validation; verify with spec tests that "abc", "5" and "1e20" stay `filter_value` problems and that row rules and attributes still refuse number strings
- [x] 1.3 Render exact comparisons per field type and split mixed lists and ranges; bump `ENGINE_VERSION`; verify against DuckDB, binding as the worker does, for integer, HUGEINT, UHUGEINT, DECIMAL and DOUBLE columns: neighbouring values, every operator, mixed lists and ranges, nulls, values the type can't hold, non-finite values; and that number-only SQL is unchanged
- [x] 1.4 Derive measure types; verify sum (integer and decimal), min, max, count and calculation filters against DuckDB with neighbouring values
- [x] 1.5 Verify through the API that returned values filter the same field

## 2. Reports and web

- [x] 2.1 Accept number strings in report filters and prompt answers; verify with report tests, including drill filters for a clicked and an ancestor value
- [x] 2.2 Keep digits in the filter and prompt inputs; verify with web tests of single values, ranges, lists and reopening, including `9007199254740991.1`

## 3. Integration

- [x] 3.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass
