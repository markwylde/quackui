# Design

## Context

- `sources-and-models` stores each model as immutable versions: a `ModelDefinition` with tables, dimensions, measures, joins and hierarchies, plus bindings of alias to source.
  - Validation already guarantees that joins are many-to-one into dimension tables, that the join graph has no cycles or second paths, and that semi-additive measures point at a reachable date dimension.
  - Model status (`ok` / `needs_review`) is computed on read from source fingerprints.
- Sources are DuckDB files under `/data` or `/uploads`. Introspection already opens them in a private in-memory DuckDB inside a Bun Worker, with `ATTACH … (READ_ONLY)`, containment checks, no external access and no extension autoload (`packages/catalog/src/introspect.ts`). The query engine reuses that sandbox.
- `@duckdb/node-api` supports prepared statements with positional parameters, which we use for every filter value.

## Goals / Non-Goals

**Goals:**
- One compiler that every consumer (report blocks, runs) uses, producing SQL that is correct across facts and over time.
- Safe execution: read-only, bounded in time, memory, rows and concurrency, and never blocking the API thread.
- A cache that can't serve stale numbers after a file changes.

**Non-Goals:**
- UI (report builder).
- Totals and subtotals.
- Query history (runs).
- Cross-model queries.
- Write-back.
- Non-DuckDB sources.
- Automatic ancestor levels for periodic hierarchy levels (the report builder's drill adds them).

## Decisions

### Package layout

`packages/query`:
- `src/spec.ts`: normalisation and cache-key input.
- `src/plan.ts`: resolves the spec against a definition into a plan of passes; reports problems.
- `src/sql.ts`: renders a plan to SQL text plus a parameter list.
- `src/index.ts`.

These are pure and browser-safe. That allows a client-side SQL preview later, and makes the package unit-testable against small sample files.

Execution lives in the API (`apps/api/src/query/`), next to the sources worker. Contracts go in `packages/shared/src/query.ts`.

*Alternative:* compile inside the worker. Rejected: the API must validate and report problems synchronously, before spending a worker.

### Query spec

```ts
QuerySpec = {
  dimensions: string[];            // dimension ids, output order
  measures: string[];              // measure ids, output order
  filters?: Filter[];              // AND-ed
  sort?: { field: string; dir: "asc" | "desc" }[];
  limit?: number;                  // top N, 1..maxRows
}
Filter = { field: string; op: Op; values?: (string | number | boolean)[] }
RunOptions = { cache?: "use" | "refresh" }  // POST body: { spec, cache? }
```

- **Operator arity:** `is_null` and `not_null` take 0 values, `between` takes 2, `in` and `not_in` take 1..1000, and the rest take 1.
- **Kinds:**
  - A field's kind is the dimension's `kind`. For a measure it is `number` for `sum`/`avg`/`count`/`count_distinct`, and the column's catalog kind for `min`/`max`. This is why planning takes the source catalogs as well as the definition.
  - Values must match the kind: numbers for `number`, `YYYY-MM-DD` for `date`, booleans for `boolean`, strings for `text`.
  - `contains` and `starts_with` apply to `text` only.
- **Errors:** zod shape errors stay `400 bad_request` (from `handler()`). Semantic problems (unknown ids, kinds, arity, incompatibility, duplicates, sort/measure-filter on a field not in the query) are `400 invalid_query` with `details.problems: Problem[]`, the same shape models use. Problems carry `itemId` (the field) and, for incompatibility, both ids in the message.
- **Normalisation** (cache key and canonical SQL): first each `in`/`not_in` value list is sorted and de-duplicated, then filters are sorted by `JSON.stringify`. Field order is kept because it defines column order. The effective limit `min(limit ?? maxRows, maxRows)` is part of the normalised form.

### Planning (multi-pass)

`plan(definition, catalogs, spec, { maxRows })` returns `{ plan } | { problems }`.

1. **Index the definition.** Build tables by `refKey`, an adjacency list of joins (from → to), dimensions and measures, and each column's catalog type.
2. **Group measures into passes** by `refKey(measure.table)`, in first-appearance order. Each semi-additive measure whose `over` dimension is *not* requested goes into a pass keyed by (fact, over). Several such measures with the same key share it. Other measures share their fact's plain pass. A measure on a dimension table (for example `dim_product.list_price`) is handled the same way, with that table as the pass root.
3. **Find each pass's join tree.** From the pass root, run a BFS over joins. Validation guarantees at most one path to each table, so this is a tree. The pass's *needed* dimensions are the requested dimensions, the dimension filters and, for a latest-period pass, its `over` dimension. Each must be on a table in the tree. Otherwise the plan fails with an `incompatible` problem naming the dimension and the measure. Only the edges on paths to needed tables are joined.
4. **Dimensions-only queries.** If one table holds all requested and filtered dimensions, it is the root, so its members are listed, including unsold products. Otherwise, the candidate roots are tables whose tree reaches all of them, ordered by dimension tables first, then fewest joins needed, then `refKey`. This never depends on definition order. If there is no candidate, the plan fails with `incompatible`. The result is one pass with `SELECT DISTINCT`.
5. **Render each pass as a CTE `p<i>`.**
   - It selects the requested dimension expressions as `d0..dn` and aggregates as `m<k>`, where `k` is the measure's index in the spec.
   - It reads `FROM root t0` with a `LEFT JOIN` per needed edge (`tj.col = tk.col` for each column pair), applies `WHERE` dimension filters, and `GROUP BY d0..dn`. With no dimensions it is a single-row aggregate.
   - **Latest-period passes** use an inner subquery over the joined, filtered rows. It selects the needed expressions plus `o = <over expr>` and `lo = max(o) OVER (PARTITION BY d0..dn)`, and keeps `WHERE o IS NOT NULL AND o = lo`. Unknown dates are ignored, and a group whose dates are all unknown yields no rows in this pass. It therefore merges as null, so the group still appears if another pass or the key union has it (see step 6). The outer aggregate then runs normally. Snapshots are assumed complete per date (documented in the README): a product missing from the latest snapshot does not carry forward an older balance.
   - **Aggregates:**
     - `sum(x)`, `avg(x)`, `min(x)` and `max(x)` map directly.
     - `count` is `count(x)`, or `count(*)` for row counts.
     - `count_distinct` is `count(DISTINCT x)`.
6. **Merge.**
   - One pass: select from `p0`.
   - Several passes with dimensions: `k AS (SELECT d0..dn FROM p0 UNION SELECT d0..dn FROM p1 …)`. `UNION` de-duplicates, and its set semantics treat nulls as equal. Then `k LEFT JOIN p0 ON k.d0 IS NOT DISTINCT FROM p0.d0 AND … LEFT JOIN p1 ON …`. Every combination present in any pass appears once, and each pass contributes at most one row to it because a pass is grouped by exactly those keys.
   - With no dimensions, the single-row passes are `CROSS JOIN`ed (each has exactly one row).
7. **Outer query.**
   - It explicitly projects `c0..` in the requested field order: dimensions first, as listed, then measures as listed.
   - It applies measure filters in `WHERE`, then `ORDER BY` with the requested sort (`NULLS LAST`), followed by every remaining dimension ascending (`NULLS LAST`) as tie-breakers.
   - It ends with `LIMIT ?`, whose bound value is the effective limit + 1. The extra row detects truncation, and the executor drops it.
   - Labels come from the definition, not SQL.

**Expressions:**
- A dimension of kind `text` over a non-text column renders as `CAST(tj."col" AS VARCHAR)` everywhere: select, group, filter and sort.
- A `date` dimension over a `TIMESTAMP`/`TIMESTAMPTZ` column compares as `CAST(tj."col" AS DATE)` in filters, so `eq` covers the whole day and `between` includes both end days. The worker sets `TimeZone = 'UTC'`. The selected value keeps the column's own type.

**Filter SQL:**
- `ne` becomes `x IS DISTINCT FROM ?`, and `not_in` becomes `(x IS NULL OR x NOT IN (?, …))`. Negative filters keep unknowns.
- `eq`, `in`, the comparisons, `between`, `contains` and `starts_with` use plain SQL, which excludes nulls.
- Measure filters on a merged null value exclude that row, except for `is_null`.

**Identifiers:**
- Table references render as `"alias"."schema"."table"`, and columns as `t<i>."column"`.
- Every identifier is double-quoted with embedded `"` doubled.
- Aliases are validated by `AliasSchema`. Labels never appear in SQL.

**Values:**
- Values are `$1..$n` parameters. Dates bind as `DATE` casts, `CAST($n AS DATE)`.
- Text comparisons are exact. `contains` and `starts_with` use `strpos(x, $n) > 0` and `starts_with(x, $n)`, so `%` and `_` have no special meaning.

*Why a FULL OUTER JOIN on dimensions rather than `UNION ALL` + re-aggregate?* Re-aggregation breaks `avg`, `count_distinct` and semi-additive measures. Joining finished passes at the same grain keeps every measure exact.

*Why LEFT JOIN rather than INNER JOIN?* An inner join silently drops fact rows with unmatched keys, which makes totals disagree with the fact table. Left joins on many-to-one edges never multiply rows.

### Execution

`QueryService.run(modelId, body, { signal })`:

1. **Load and check the model.** Load the model, its current version, its sources and their catalogs in one read.
   - **Precedence:** a source that is pending, missing or in error, or that has no catalog, gives 409 `source_not_ready` naming the sources. A changed fingerprint gives 409 `model_needs_review` with `changes`.
   - Then `validate(definition, catalogs)` (from `@quackui/catalog`) runs against the *current* catalogs and stats, ignoring `unreviewed`. Any problem, such as a `join_target_not_unique` after a data change, gives 409 `model_needs_review` with `problems`.
   - Data-dependent key uniqueness is only as fresh as the last scan, which runs every 10 minutes and on rescan. This residual risk is documented.
2. **Plan.** Problems give 400 `invalid_query`.
3. **Cache lookup.** The service `stat`s every source file now (cheap, on the API thread) and builds the key `sha256(JSON.stringify([ENGINE_VERSION, modelId, version, normalisedSpec, effectiveLimit, sources.map(s => [alias, id, fingerprint, size, mtimeMs]).sort()]))`.
   - When the TTL is greater than 0 and `cache !== "refresh"`, it looks the key up where `expires_at > now()`. A hit bumps `hits` and returns with `cached: true`.
4. **Admission.** An in-process limiter allows `QUACKUI_QUERY_CONCURRENCY` running queries and `QUACKUI_QUERY_QUEUE` waiting ones, in FIFO order. When it is full, the service answers 503 `busy` with `Retry-After: 5`. The timeout clock starts at admission, so time spent waiting counts. If the request's `AbortSignal` fires while waiting, the entry is removed. If it fires while running, the service cancels as in step 6.
5. **Run.** The service spawns a Worker (`query/worker.ts`) with `{ attachments: [{ alias, path, roots }], sql, params, maxRows, maxBytes, memoryMb, threads }`. The worker:
   - Creates an in-memory DuckDB with `autoload_known_extensions=false`, `autoinstall_known_extensions=false`, `threads`, `memory_limit`, `temp_directory=''` and `max_temp_directory_size='0B'` (no spilling), and `TimeZone='UTC'`.
   - Attaches each source with `attachReadOnly(con, path, roots, alias)`, the resolve, attach and re-check logic extracted from introspection.
   - Sets `enable_external_access=false` and `lock_configuration=true`.
   - Prepares and binds the statement, then streams chunks. It stops after `maxRows + 1` rows. While converting, it sums an estimate of the serialised size and aborts with `too_large` past `QUACKUI_QUERY_MAX_RESULT_MB`.
   - Listens for a `cancel` message and calls `connection.interrupt()`.
6. **Cancellation.** On timeout or abort, the service posts `cancel`, waits up to 2 s for the worker to finish, then calls `worker.terminate()`, and always releases the slot. Task 1.0 spikes this under the pinned Bun and DuckDB versions: repeated timeouts must not leave DuckDB threads running or memory growing. If `interrupt` plus `terminate` does not guarantee that, execution moves to a `Bun.spawn`ed child process that can be killed. The interface stays the same.
7. **Error mapping:**
   - Timeout: 504 `query_timeout`.
   - DuckDB out-of-memory, or the result over its byte cap: 422 `query_too_large`.
   - Containment failure: 409 `source_not_ready`, and the source is marked for rescan.
   - Anything else: 500 `query_failed`. The DuckDB message is logged and a generic message is returned.
8. **Store.** After success, the service re-`stat`s the files. If any size or mtime differs from the key, it does not cache the result; the result is still returned. Otherwise, when the TTL is greater than 0 and the result is within `QUACKUI_QUERY_CACHE_MAX_KB`, it runs `INSERT … ON CONFLICT (key) DO UPDATE`.

**Spike result (task 1.0, Bun 1.4.5, `@duckdb/node-api` 2.0.1-r.1):**
- `connection.interrupt()` stops a running query within about 10 ms.
- A worker that closes its connection and instance (`closeSync`) before replying leaves nothing behind. Across 20 repeated cancellations, threads stayed flat (16–18) and RSS levelled off around 120 MB.
- Calling `worker.terminate()` without closing DuckDB first leaks about 50 native threads per worker. After about 20 such terminations Bun aborted the process.

So the protocol is:
1. The worker always closes DuckDB in a `finally` block, then replies.
2. On timeout or abort, the service posts `cancel` and waits for that reply. It does not need to terminate.
3. Only if no reply arrives within the 2 s grace period does the service terminate the worker, and it logs an error saying the process should be restarted, because that path leaks native threads.

*Why a Worker per query?* Isolation and cancellation, and the sources worker already proves the pattern. Spawning one costs a few milliseconds; a pool can come later.

### Result format

```ts
QueryResult = {
  columns: { id: string; label: string; role: "dimension" | "measure"; type: string }[];
  rows: (string | number | boolean | null)[][];
  rowCount: number; truncated: boolean;
  sql: string; params: (string | number | boolean)[];
  durationMs: number; cached: boolean; modelVersion: number; ranAt: string;
}
```

Values are converted from DuckDB's JS value types:
- Booleans become booleans.
- Integer types (`TINYINT` to `HUGEINT`, `U*INT`) become numbers within ±2^53, otherwise decimal strings.
- `FLOAT` and `DOUBLE` become numbers, with `NaN` and `±Infinity` as strings.
- `DECIMAL` becomes a number when its canonical string has at most 15 significant digits, so it round-trips exactly, otherwise its exact string. Consumers handle both.
- `DATE` becomes `YYYY-MM-DD`.
- `TIMESTAMP` becomes `YYYY-MM-DDTHH:MM:SS[.ffffff]` (no zone), and `TIMESTAMPTZ` becomes the same in UTC with `Z`. Microseconds are kept.
- Other types become their string form.

Columns carry `kind` (`text | number | date | boolean`) and the DuckDB `type`, so consumers can format. Fresh results and cached results are identical after the JSON round trip, and a test checks this.

### Cache table (migration `0004`)

```sql
CREATE TABLE query_cache (
  key text PRIMARY KEY,
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  model_version int NOT NULL,
  result jsonb NOT NULL,
  bytes int NOT NULL,
  hits int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX query_cache_expires ON query_cache (expires_at);
CREATE INDEX query_cache_model ON query_cache (model_id);
```

- A pg-boss queue `query-cache.purge` (cron `*/15 * * * *`) deletes expired rows. If the sum of `bytes` is still above `QUACKUI_QUERY_CACHE_TOTAL_MB`, it deletes the oldest rows until the total is under the cap.
- Deleting a model cascades to its cached results.
- A new model version needs no purge, because the version is part of the key.

### API

- **`POST /api/models/:id/query`:**
  - Requires the `viewer` role (any signed-in user); CSRF is checked by `handler()`.
  - The body is `{ spec, cache? }`, and the response is a `QueryResult`.
- **`POST /api/models/:id/query/sql`:** the same body; returns `{ sql, params, modelVersion }`.
- Both go through `handler()` with zod schemas from `packages/shared`.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `QUACKUI_QUERY_TIMEOUT_S` | 60 | per query, including queueing |
| `QUACKUI_QUERY_MAX_ROWS` | 100000 | row cap and maximum `limit` |
| `QUACKUI_QUERY_MAX_RESULT_MB` | 50 | result size cap |
| `QUACKUI_QUERY_CONCURRENCY` | 4 | queries running at once per API process |
| `QUACKUI_QUERY_QUEUE` | 32 | queries waiting per API process; beyond that, 503 |
| `QUACKUI_QUERY_MEMORY_MB` | 1024 | DuckDB `memory_limit` per query |
| `QUACKUI_QUERY_THREADS` | 2 | DuckDB threads per query |
| `QUACKUI_QUERY_CACHE_TTL_MIN` | 60 | cache entry lifetime (0 disables reads and writes) |
| `QUACKUI_QUERY_CACHE_MAX_KB` | 5120 | results larger than this aren't cached |
| `QUACKUI_QUERY_CACHE_TOTAL_MB` | 512 | total cache size kept by the purge |

Worst-case DuckDB memory is `CONCURRENCY × MEMORY_MB`, plus each worker's own overhead. The README says so, so operators can size the container.

### Testing

- **`packages/query` unit tests:**
  - Each problem kind.
  - Normalisation, including `in` values in different orders.
  - SQL shape: one CTE per fact, a separate latest-period pass with the `over` join included, and output order for interleaved measures.
  - Hostile identifiers are quoted.
  - Labels never appear in SQL.
- **Correctness tests in `packages/query`:**
  - These run compiled SQL with DuckDB against the `small` samples *and* purpose-built fixtures, and compare with hand-written reference SQL.
  - Samples: the chasm trap, `avg` from base rows, a filter in every pass, a measure filter, top N with deterministic ties, no dimensions, dimensions only (unsold products listed), the injection string, and inventory latest per store and per month, with a date filter.
  - Fixtures:
    - Orphan keys.
    - A three-fact merge where the first fact lacks a key, including composite and null keys.
    - A snowflake join (product, then subcategory table) and a composite-key join.
    - A measure on a dimension table.
    - An empty fact.
    - Two semi-additive measures sharing a pass.
    - Null and all-null snapshot dates.
    - A timestamp `eq` day filter with non-midnight events.
    - A text dimension over an integer column with `contains`.
    - `ne` and `not_in` keeping nulls.
    - `max` of a date measure, with a date measure filter.
- **Executor tests (API):**
  - Cancellation, using a test-only SQL hook on the worker (for example a `range()` cross join) to prove interrupt and terminate release the slot and memory across 20 repeated timeouts.
  - Value conversion for every type listed, and fresh results equal to cached ones.
- **API integration tests:**
  - Roles, 401 and 403.
  - Precedence: `source_not_ready` beats `needs_review`, and a non-unique key gives `needs_review`.
  - `invalid_query` versus `bad_request`.
  - Cache: hit, refresh, TTL 0, invalidation when the file changes without a rescan, no caching when the file changed mid-run, normalised equivalence, oversize results not cached, and purge by expiry and by total size.
  - Timeout through a valid model query with a tiny timeout over the medium-scale cross product, the queue full returning 503, and a client abort freeing the slot.
  - Files untouched.
  - Preview applies the same gates and never caches.
- **Smoke:** one query against the retail sample.
- **e2e:** one query through the API from a signed-in browser context.

## Risks / Trade-offs

- **[Merging many passes costs more than one `GROUP BY`]** → Only queries spanning several facts, or using latest-period measures, pay it. Single-fact queries compile to one plain `GROUP BY`.
- **[Latest per group assumes complete snapshots]** → This is documented. Carrying forward last-known balances per entity needs entity-grain metadata, which is a later model feature.
- **[Data-dependent key uniqueness is checked against the last scan's stats]** → A file changed after the scan, but before the query, can briefly fan out. The live `stat` in the cache key at least avoids caching it, the 10-minute scan catches it, and declared keys are unaffected.
- **[`worker.terminate()` may not stop native work promptly]** → Spike task 1.0. The fallback is child processes.
- **[Per-process limits]** → Several API replicas multiply them. QuackUI ships one API container; this is documented.
- **[A periodic level grouped without its ancestors merges periods]** (month without year) → This is documented, and the report builder's drill adds ancestors.

## Migration Plan

Migration `0004` is additive. Rolling back leaves an unused table. The cache can be truncated at any time.
