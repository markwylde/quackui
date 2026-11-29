# Tasks

## 1. Catalog

- [x] 1.1 Add `structure()` to `packages/catalog` (structure-only read sharing introspection's open rules); reuse `readStructure()`, no row counts or statistics; test that its fingerprint equals introspection's for DuckDB and Parquet, and that it refuses files outside the roots

## 2. Scan

- [x] 2.1 Add a migration with `sources.needs_refresh`, and the `structure` worker operation; typecheck passes
- [x] 2.2 Mark changed ready sources for refresh, check structures before introspection, and introspect pending before refreshed; tests in `apps/api/test/sources.test.ts` cover same structure (DuckDB and Parquet), changed structure, unopenable file, failed statistics, order, and recovery of a flagged source that was interrupted or disappeared
- [x] 2.3 Test in `apps/api/test/query.test.ts` that, with introspection paused mid-refresh and a warm cache, queries are answered with the new data, are refused after a structure change is found, and need review when a refresh finds a broken key

## 3. Checks

- [x] 3.1 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` pass
