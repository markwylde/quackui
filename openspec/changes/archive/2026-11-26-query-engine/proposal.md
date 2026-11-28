# Proposal

## Why

Models now describe the business view of the sample and uploaded DuckDB files, but nothing turns a model into answers. The report builder (next change) and scheduled runs (the change after) both need one place that takes "these dimensions, these measures, these filters" and returns correct numbers. "Correct" is the hard part: a naive single `SELECT … JOIN … GROUP BY` across two facts double-counts (the chasm trap), and summing a stock level over time is wrong (semi-additive measures). This change delivers that engine once, so every block and every run gets the same, safe numbers.

## What Changes

- **Query spec:** a JSON contract naming a model, dimensions and measures by their model item ids, filters, sort and a top-N limit. It is validated against the model's current version.
- **Compiler** (new `packages/query`, pure TypeScript): turns a model plus a query spec into DuckDB SQL.
  - Measures are grouped by their fact table, and each fact is aggregated in its own pass, at the requested grain, through its many-to-one joins. The passes are then full-outer-joined on the shared dimensions (multi-pass SQL). Chasm and fan traps cannot double-count.
  - Semi-additive measures take the last period of their date dimension when that dimension is not in the query.
  - Dimension filters apply before aggregation, and measure filters apply after it.
  - Dimensions that can't be reached from a requested measure's fact are reported as incompatible rather than silently cross-joined.
  - Values are always bound as parameters, and identifiers are always quoted.
- **Executor:** runs the SQL in a Bun Worker. A private in-memory DuckDB attaches each source `READ_ONLY` under its model alias, with external access and extension loading off. Each query has a timeout, a memory limit, a row cap and a result-size cap; bounded concurrency and a bounded queue (503 when full) protect the server, and aborted requests are cancelled.
- **Runnable check:** before running, the model's current version is checked against the current catalogs (not only fingerprints), so a join key that stopped being unique after a data change refuses the query instead of double-counting.
- **Result cache:** results are stored in a Postgres key/value table. The key is a hash of the model version, the normalised spec, the effective limit and each source's identity, fingerprint and live file size and modification time, so a changed file never serves stale numbers. Entries expire after a configurable TTL and are swept by a pg-boss job. A caller can bypass the cache.
- **API:**
  - `POST /api/models/:id/query` runs a spec for any signed-in user. It returns typed columns, rows, the SQL and its parameters, timing, a truncation flag and whether the result came from the cache.
  - `POST /api/models/:id/query/sql` returns only the SQL, as a preview.
- New configuration (`QUACKUI_QUERY_*`), migration `0004`, docs, and tests against the generated samples. These include checks that multi-pass results match hand-written reference SQL.

## Capabilities

### New Capabilities
- `query-engine`: the query spec, how it is compiled to safe multi-pass SQL, sandboxed read-only execution, result format, caching and the query API.

### Modified Capabilities
- None. The semantic-models definition is consumed as is.

## Impact

- **New package:** `packages/query`.
- **New API code:** `apps/api/src/query/` (worker, service, routes).
- **New migration:** `apps/api/migrations/0004_query_cache.sql`.
- **Shared contracts:** `packages/shared/src/query.ts`.
- **Catalog:** `packages/catalog` exports its read-only, containment-checked attach so that introspection and queries share it.
- **Config and docs:** the README configuration table and `.env.example`. The Docker images copy the new package.
- **Out of scope:**
  - Any UI. The report builder (next change) is the first consumer.
  - Totals and subtotals rows.
  - Query history. Runs (change 5) store executed SQL.
  - Automatic addition of hierarchy ancestors when grouping by a periodic level.
