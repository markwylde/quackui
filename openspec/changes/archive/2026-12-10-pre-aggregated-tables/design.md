# Design: Pre-aggregated tables

## Context

See proposal.md (Why). Today, each query compiles to multi-pass SQL in `packages/query`:
- `plan.ts` makes one `Pass` for each pair of root table and latest-over dimension.
- `sql.ts` `renderPass` renders each pass as `FROM root LEFT JOIN ...`, then a WHERE holding the dimension filters and then the row filter, then a GROUP BY.

Queries run in a fresh in-memory DuckDB for each worker. DuckDB sources are attached `READ_ONLY` and are not on `allowed_paths`; only Parquet and CSV files are. There is no writable DuckDB store.

Source state is read two ways:
- `fileState` (size and mtimeMs, plus the WAL) feeds the result cache key.
- `batchSourceState` (realpath, dev, ino, size, mtimeNs, ctimeNs, plus the WAL, or the Postgres connection version) guards batches.

Models are versioned immutable definitions managed by admins.

## Goals / Non-Goals

**Goals**
- Results equivalent by construction for every request shape served from an aggregate.
- No change to cache keys or the query request shape. Results gain an optional `aggregates`.

**Non-Goals**
- Rolling a fine dimension up to a coarser derived one, such as Date to Month. Dimensions match by id.
- Aggregates over Postgres sources.
- Serving detail queries, dimensions-only queries, dimension aggregations (`dim~agg`), or measures with a row formula.
- Cron schedules for refresh.
- Prometheus metrics.
- Browser commands for aggregates.
- API-token access to aggregate routes. They are session-only, which is the default for undeclared routes.

## Decisions

### D1. Aggregates live beside the model, not in its versioned definition
The migration adds two tables:
- `model_aggregates(id, model_id → models ON DELETE CASCADE, label, definition jsonb {table, grain[], measures[]}, enabled, auto_refresh, hits, last_used_at, created_*, updated_*)`, with a unique index on `(model_id, lower(label))`.
- `aggregate_builds(id, aggregate_id → model_aggregates ON DELETE CASCADE, status queued|building|ready|failed|superseded|discarded, signature, source_state jsonb, layout jsonb, file, rows, bytes, fact_rows, error, error_code, requested_at, started_at, ended_at)`, with a partial unique index on `(aggregate_id) WHERE status = 'queued'`.

A third table, `aggregate_trash(aggregate_id, deleted_at)`, has no foreign keys. An `AFTER DELETE` trigger on `model_aggregates` fills it, so deleting an aggregate, or a model (by cascade), always records the aggregate's folder, which is removed once the grace period has passed (D10).

**Rejected:** putting aggregates in `ModelDefinition`. Every model save would then make a version that invalidates every build.

Freshness uses a **signature** instead of the model version. The signature is a hash of the following, so unrelated edits keep builds usable:
- `AGGREGATE_FORMAT` (a constant, bumped if the layout or rollups change);
- the root table ref;
- each grain dimension's id, table, column and kind;
- each kept measure's id, table, column, aggregation and additivity;
- the join edges on the `joinsFor` path from the root to the grain tables.

### D2. One immutable DuckDB file per build
A build writes `<QUACKUI_AGGREGATES_DIR>/<aggregateId>/<buildId>.duckdb` in a dedicated Bun Worker, `apps/api/src/aggregates/worker.ts`:
1. Open DuckDB on `<buildId>.duckdb.tmp` with the same settings as the query worker: no autoload, memory limit, threads, `TimeZone='UTC'`, and no temp spill.
2. Attach sources with `openSources`, read-only. DuckDB still writes and checkpoints its own main file after `enable_external_access=false` (verified), so no second database is needed.
3. Run `CREATE TABLE agg AS <build SQL> LIMIT cap+1` and check the row count. Then `SELECT count(*)` over the root table gives `fact_rows`.
4. Run `CHECKPOINT`, close, and `rename` to the final name.

The table layout:
- Grain columns `g<j>`, one per distinct physical `(table, column)` among the grain dimensions, holding the raw column with its original type. `layout.dims` maps each grain dimension id to its `g<j>`.
- Part columns `s<i>` (sum), `n<i>` (non-null count, or row count), `x<i>` (min), `y<i>` (max) and `d<i>` (distinct count), per kept measure. `layout.measures` maps each measure id to its parts, and `layout.types` records each part's DuckDB type.
- Sums are stored as DuckDB's `sum()` gives them (`HUGEINT` for integers, `DECIMAL(38,s)` for decimals). The rollup sums them again as `DECIMAL(38,0)` (or `DECIMAL(38,s)`), so the result stays exact, then casts back to the base query's type (D5).

The API reads `sourceSnapshot` (D7) before the build, and the worker re-reads it after. A difference fails the build with `source_changed`. When publishing, the build row is marked `ready` only if the aggregate still exists, is enabled, and the build's signature equals the current one. Otherwise it is marked `discarded` and its file goes to the trash. Publishing marks the previous `ready` build `superseded`.

**Rejected:**
- One shared writable DuckDB: it brings locking and WAL interplay.
- Parquet files: exact type preservation is simpler with DuckDB.

### D3. Parts per aggregation
| model aggregation | parts kept | derivable requests |
|---|---|---|
| sum | s | sum |
| count | n | count |
| avg | s, n | avg, sum, count |
| min / max | x / y | min / max |
| count_distinct | d | count_distinct (exact grain only) |

For `avg`, `n` is `count(col)`, which counts non-null values, the same count `avg` and `count(col)` use. Overrides `m~agg` are served when they are derivable. `baseMeasureId()` gives the model measure id before an override (an exact-id match takes precedence, as today), and the planner looks up parts by it.

### D4. Eligibility in the planner (pure)
`plan()` receives `aggregates: AggregateCandidate[]`. Each candidate is `{id, rows, table, grain: Set<dimId>, layout, alias}`. The API passes only fresh, enabled, valid candidates.

Candidates are ignored for:
- detail queries;
- dimensions-only queries;
- `plan.row.kind === "none"`.

Each pass gets `aggregate?: candidate` when all of these hold:
- `pass.root` equals the candidate table;
- every `plan.resolved.dims` entry is either a physical dimension in the grain, or a dimension calculation whose expression has only `dim` leaves, all in the grain (any `rowcol` leaf disqualifies it);
- every `dimFilters` dimension satisfies the same rule;
- every condition dimension of an `anyOf` row filter is in the grain;
- `latestOver` is in the grain, if set;
- every pass measure has no `expr` and is not a dimension-measure, and its requested aggregation is derivable from the parts for its base measure id;
- for `count_distinct`, every grain dimension appears in `plan.resolved.dims` as an unmasked physical dimension (D6).

Among eligible candidates the planner picks the one with the fewest rows, breaking ties by id. `compile` returns `aggregates`, the ids of the candidates actually rendered.

### D5. Rendering a pass from an aggregate
`renderPass` takes a source abstraction:
- `FROM "_agg<k>".main.agg t0`, with no joins;
- `col(table, column)` resolves through `layout` to `t0.g<j>`;
- catalog type lookups, used for the VARCHAR cast and timestamp filters, are unchanged because the raw type is preserved.

Dimension expressions, filters, folds, the fold semi-join and row-rule predicates all go through `dimExpr` and `dimFilter`, so they work unchanged.

Measures roll up as follows (T is the recorded base type):
- sum: `CAST(sum(s) AS T)`.
- count: `CAST(coalesce(sum(n), 0) AS BIGINT)` in the plain branch. The latest-over branch keeps its `CASE WHEN count(*) FILTER(keep) > 0` wrapper.
- min and max: `min(x)` and `max(y)`.
- avg: `CAST(sum(s) AS DOUBLE) / nullif(sum(n), 0)`.
- count_distinct: `any_value(d)`.
- masked: as before.

The latest-over branch selects the parts plus `o` and rolls up with `FILTER (WHERE o IS NOT NULL AND o = lo)`. An aggregate row exists exactly when base rows exist, so the existence check is preserved.

In a folded re-render, a pass holding `count_distinct` renders from base rows, because "Other" merges groups.

The attach alias `_agg<k>` can't collide with a model alias, because `ALIAS_PATTERN` requires aliases to start with a letter.

### D6. Distinct counts only at exact, unmasked grain
Grouping by every grain dimension, each unmasked, means each result group is exactly one aggregate row. Masking collapses values to NULL and so merges groups; dimension calculations may also merge groups. Both cases therefore read base rows.

### D7. One source snapshot for freshness, batches and runs
A new `sourceSnapshot(loaded)` reuses `batchSourceState`'s per-file state, plus the schema fingerprint and the CSV `introspected_at`, keyed by alias. A build records the snapshot entries of the aliases it reads. `candidates(snapshot)` keeps the latest `ready` build of each enabled aggregate when:
- `signature(def, aggregate)` equals the build's signature;
- each recorded entry equals the snapshot's.

The snapshot is taken at different points per path:
- **Single queries (`run`):** in `load()`. A source changing between load and execution is the existing "changed while running" case: the result is returned but not cached, because `fileState` is compared before and after. A result that read an aggregate is also cached only if the source state still equals the one the aggregate was chosen against.
- **Batches and report runs:** candidates are computed from the same snapshot captured as `baseline`. `assertStable` then guarantees that nothing changed during the batch. Report runs have no stability check, so each prepared query re-reads the source state before it runs and reads base rows if it changed (`stillFresh`).
- **SQL preview:** computes candidates for display only and never requests builds.

Only `run`, batch and run paths request builds for stale candidates they skip. They call `requestBuild` (fire-and-forget) for each enabled, valid, `autoRefresh` aggregate on the queried model that wasn't fresh.

`requestBuild(aggregateId, {manual})`:
1. Unless manual, skip when the latest build `failed` with the same signature and source state, or when any build ended less than 60 s ago.
2. `INSERT ... status 'queued' ON CONFLICT DO NOTHING` on the partial unique index; at most one queued.
3. In the same transaction, through `bossDb(tx)`, `boss.send("aggregates.build", {buildId})`.

The job:
1. Takes a per-aggregate advisory lock, so builds of one aggregate run one at a time across instances.
2. Marks the row `building`, recording `started_at` and the signature it builds.
3. Runs, then publishes per D2.

Edits that change the signature request a build. A queued row picks up the latest definition when it starts. A running build of an old signature is discarded at publish, and the edit has already queued its successor.

After each `sources.scan`, `refreshStale()` requests builds for all stale, enabled, auto-refresh aggregates.

A `reconcile` runs every minute and at startup:
- `building` rows with `started_at < now - (timeout + 5 min)` are marked `failed` with `interrupted`;
- `queued` rows older than 10 min with no live job are re-sent.

`invalid` status is computed on read with `validateAggregate` against the current version and catalogs.

### D8. Worker attachments
The query worker gets `aggregates: {alias, path}[]` only for the ids in `compiled.aggregates`. `openSources` attaches each with the existing contained-attach routine against `QUACKUI_AGGREGATES_DIR`, `READ_ONLY`, and does **not** add it to `allowed_paths`.

An attach failure reports `code: "aggregate"`. Unlike source containment, it is not treated as `source_not_ready`: the service recompiles without candidates and runs once more from base rows.

### D9. Hits
After a run that executed SQL, the API increments `hits` and sets `last_used_at` for `compiled.aggregates`, fire-and-forget. Cached results carry their stored `aggregates` and count no hits. `QueryResultSchema.aggregates` is optional, and stored run results without it read as none.

### D10. Cleanup and grace
Grace is `max(queryTimeout, batchTimeout, runTimeout) + 5 min`.

The `aggregates.purge` job runs every 15 min and deletes:
- files of `superseded`, `discarded` and `failed` builds whose `ended_at` is older than grace, together with their rows (failed rows are kept for the latest error);
- `aggregate_trash` entries older than grace;
- `.tmp` files older than grace.

The trigger records a deleted aggregate's folder in `aggregate_trash` in the same transaction as the delete, so cascade-removed rows still get their files cleaned. Temporary files are kept for at least the build timeout plus 5 min, so a running build's file is never removed.

### D11. API
Routes are admin-only and session-only. They go through `handler({access: "admin"})`, which answers 403 for non-admins:
- `GET/POST /api/models/:id/aggregates`
- `GET/PUT/DELETE /api/models/:id/aggregates/:aid`
- `POST /api/models/:id/aggregates/:aid/refresh`

POST locks the model row (`FOR UPDATE`) before counting existing aggregates, so the limit of 20 holds under concurrency.

Audit actions:
- `aggregate.create`
- `aggregate.update`, whose details list the changed keys; no-op updates are skipped
- `aggregate.delete`
- `aggregate.refresh`

### D12. UI
The model ribbon gets an **Aggregates** button for admins, like the row-security and column-security editors. It opens a dialog panel listing the aggregates as compact cards. Each card shows:
- label, status chip and a building indicator;
- rows against fact rows (reduction), size, last built, hits and last used;
- the last error, or the problems if invalid;
- actions: Refresh, Edit, Enable/Disable and Delete.

The add/edit form picks the fact table, then grain dimensions reachable from it, then measures of that fact. It has label and auto-refresh fields, and shows server problems inline. The list polls every 3 s while any aggregate is building.

## Risks / Trade-offs

- **[Risk] Subtle non-equivalence.** → An equivalence-matrix integration test compares rows and types with and without aggregates across filters, rules, semi-additive measures, folds, partitions, overrides, calculations, masked columns, empty results and CSV sources.
- **[Risk] Disk use.** → Row cap, purge, and size shown in the UI.
- **[Risk] Builds compete with queries.** → One build at a time per instance, with the query memory limit and a timeout.
- **[Trade-off] Floating-point sums can differ in their last bits.** DuckDB's parallel aggregation already does.
- **[Trade-off] A long grace keeps old files around.** They stay up to the run timeout (default 1 h).

## Migration Plan

- `0029_aggregates.sql` creates the tables and indexes.
- Compose adds the `aggregates:/aggregates` volume and the env defaults. The entrypoint prepares the directory like `/uploads`.
- `ENGINE_VERSION` goes from 8 to 9.
- Rollback: with no aggregates defined, queries are unchanged. Dropping the tables and the volume restores the previous state.
