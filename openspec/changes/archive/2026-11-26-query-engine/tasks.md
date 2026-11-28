# Tasks

## 1. Contracts and package

- [x] 1.0 Spike (Docker, pinned Bun + `@duckdb/node-api`): a Worker running a long DuckDB query is stopped by `connection.interrupt()` then `worker.terminate()`; 20 repeated timeouts leave no extra threads or RSS growth. Record the result in design.md; if it fails, switch execution to a killable `Bun.spawn` child process.
- [x] 1.1 Add `packages/shared/src/query.ts`: `QuerySpec`, `Filter`, operator list, `RunQueryRequest` (`spec`, `cache`), `QueryResult` (columns with id/label/role/kind/type), `SqlPreview` zod schemas with shape limits (50 fields, 50 filters, 1000 `in` values); export from `index.ts`; unit tests.
- [x] 1.2 Create `packages/query` (package.json with `@quackui/shared`/`@quackui/catalog` deps, tsconfig, test script), add it as a dependency of `apps/api`, update `bun.lock`, and copy it in both Dockerfiles.
- [x] 1.3 Export `attachReadOnly(con, path, roots, alias)` from `packages/catalog` (generalising introspection's resolve/attach/re-check) and use it in `introspect`/`probe`; existing containment tests still pass.

## 2. Compiler

- [x] 2.1 `spec.ts`: `normalise(spec, maxRows)` (sort/dedupe `in` values first, then sort filters; effective limit) and field checks against definition + catalogs: unknown ids, duplicates, field kinds (measure kind from aggregation/column), operator arity and kind, sort/measure filters only on queried fields; problems with item ids.
- [x] 2.2 `plan.ts`: index the definition, group measures into passes (plain per root table; latest-period per (fact, over) when `over` isn't requested), BFS join trees, needed dimensions including filters and `over`, incompatibility problems, deterministic dimensions-only root (single table, else dimension tables, fewest joins, `refKey`).
- [x] 2.3 `sql.ts`: CTE per pass with quoted identifiers and `LEFT JOIN`s on needed edges, text casts for text-kind dimensions over non-text columns, calendar-day comparisons for timestamp date filters, null semantics (`ne`/`not_in` keep nulls), latest-period subquery ignoring null dates, key-union merge with `IS NOT DISTINCT FROM` (cross join without dimensions), explicit projection in requested order, measure filters, sort `NULLS LAST` with dimension tie-breakers, `LIMIT ?` (effective limit + 1).
- [x] 2.4 Unit tests: every problem kind, normalisation equivalence, SQL shape (one CTE per fact, latest-period pass joins its `over` table, interleaved measure order), hostile identifier quoting, no labels in SQL.
- [x] 2.5 Correctness tests against hand-written reference SQL. Small samples: chasm trap, avg from base rows, filter in every pass, measure filter, top N with deterministic ties, no dimensions, dimensions only (unsold products), injection string, inventory latest per store / per month / with a date filter. Fixtures: orphan keys, three-fact merge with sparse first fact (composite and null keys), snowflake and composite-key joins, dimension-table measure, empty fact, two semi-additive measures in one pass, null and all-null snapshot dates, timestamp day filter, text dimension over integer with `contains`, `ne`/`not_in` keeping nulls, `max` date measure with a date filter.

## 3. Execution and cache

- [x] 3.1 Config: `QUACKUI_QUERY_TIMEOUT_S`, `_MAX_ROWS`, `_MAX_RESULT_MB`, `_CONCURRENCY`, `_QUEUE`, `_MEMORY_MB`, `_THREADS`, `_CACHE_TTL_MIN`, `_CACHE_MAX_KB`, `_CACHE_TOTAL_MB` with validation and tests; compose env anchor and `.env.example`.
- [x] 3.2 `apps/api/src/query/worker.ts`: in-memory DuckDB with sandbox settings (no autoload, no spilling, memory limit, threads, UTC), `attachReadOnly` per alias, external access off and configuration locked, prepared statement with params, streamed read of `maxRows + 1` rows with a byte budget, `cancel` → `interrupt()`, value conversion per design (booleans, integers, unsigned, floats, decimals, dates, timestamps) and column types; executor tests for conversion and repeated cancellation.
- [x] 3.3 Migration `0004_query_cache.sql` (`query_cache` with key, model, version, result, bytes, hits, created/expires; indexes; cascade on model delete).
- [x] 3.4 `QueryService`: load model, current version, sources and catalogs; 409 `source_not_ready`, then `model_needs_review` (fingerprints, then `validate` against current catalogs); plan (400 `invalid_query`); live `stat` cache key; lookup/refresh/TTL 0; bounded FIFO admission (503 `busy` + `Retry-After`) with abort removal; worker run with timeout (cancel, 2 s grace, terminate, always release); error mapping (504, 422, 409, 500); re-`stat` and store only when unchanged and within size cap.
- [x] 3.5 pg-boss queue `query-cache.purge` on `*/15 * * * *` deleting expired rows and then oldest rows above the total size cap; register in `startJobs`.

## 4. API

- [x] 4.1 Routes `POST /api/models/:id/query` and `POST /api/models/:id/query/sql` through `handler()` (viewer role, CSRF, zod), passing the request's abort signal; register in `app.ts`; add `api.runQuery`/`api.previewQuery` to the web client.
- [x] 4.2 Integration tests: viewer runs, anonymous 401, bad origin 403, unknown model 404, `source_not_ready` precedence over `model_needs_review`, non-unique key → `model_needs_review`, `bad_request` vs `invalid_query`, result shape and types (fresh equals cached), cache hit / refresh / TTL 0 / file change without rescan / file changed mid-run not cached / normalised equivalence / oversize not cached, purge by expiry and total size, timeout 504 then next query OK, queue full 503, client abort frees the slot, files unchanged, preview applies the same gates and never caches.

## 5. Docs and verification

- [x] 5.1 README: "Queries" section (multi-pass, semi-additive with complete-snapshot assumption, null and date filter semantics, caching and freshness, limits and memory sizing, periodic levels without ancestors) and configuration rows; `packages/query/README.md` describing the plan → SQL steps; AGENTS.md layout line.
- [x] 5.2 Smoke: create (or reuse) a retail model and run one query; e2e: run a query through the API from a signed-in browser context.
- [x] 5.3 Run `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`, lint and typecheck on a clean stack; all pass.
