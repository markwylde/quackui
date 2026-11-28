# Design

## Context

This change builds on what `bootstrap-monorepo` already provides:

- `apps/api` (Bun.serve) routes everything through `handler()` with zod validation. It uses Postgres via `Bun.sql` with forward-only migrations, runs pg-boss jobs, and generates samples in a Worker.
- `packages/seed` writes `retail.duckdb` and `web_analytics.duckdb` into `/data/samples`. They deliberately include modelling edge cases (see `packages/seed/README.md`).
- `apps/web` has coming-soon pages for Sources and Models.

The API container mounts `/data` (the host folder) and `/uploads` (a volume). The query engine (next change) will `ATTACH` sources under model aliases, so this change fixes the alias and definition format it will consume.

## Goals / Non-Goals

**Goals:**
- Introspection and inference are pure and deterministic, so they can be unit-tested against the samples.
- One definition format shared by API, web and the coming query engine.
- DuckDB work never blocks the HTTP event loop.

**Non-Goals:**
- Querying data or previewing rows. That belongs to the query engine change.
- AI-assisted inference. The `reason` and `confidence` fields leave room for it later.
- Non-DuckDB sources (CSV, Parquet, Postgres). Watching the file system for changes is also out; the periodic scan covers it.
- Per-model permissions. Role checks only.

## Decisions

### Package layout
A new `packages/catalog` holds four modules:
- `discover.ts`: walks a root and yields candidate files.
- `introspect.ts`: path to `Catalog`, using `@duckdb/node-api`.
- `fingerprint.ts`: `Catalog` to sha256 hex.
- `infer.ts`: `Catalog[]` to draft `ModelDefinition`.

The API owns persistence, jobs and HTTP. This keeps the inference rules testable without Postgres. **Alternative:** putting it all in `apps/api`. Rejected, because the query engine and later tooling reuse the catalog types and introspection.

### Discovery
The walk starts at `/data` and does not follow directory symlinks. A file symlink is accepted only if its `realpath` stays under `/data`. Hidden entries, `*.tmp-*` and `*.wal` are skipped. Accepted extensions are `.duckdb`, `.ddb` and `.db`.

A candidate is accepted only if bytes 8..11 of its header are `DUCK`, DuckDB's file magic. This rejects SQLite or text files named `.db` cheaply, without opening them.

Each scan reconciles `sources` by `(location, relative_path)`. It covers new `/data` files and every registered source, including uploads, whose file it re-checks. The source state machine is:

| From | Event | To |
|---|---|---|
| (new) | file found | `pending` |
| any | file gone | `missing` (catalog kept) |
| `missing` | file back | `pending` |
| `ready` | size or mtime changed | `pending` |
| `error` | every scan | `pending` (retried even if unchanged, e.g. after a writer releases its lock) |
| `pending` | introspection succeeds | `ready` |
| `pending` | introspection fails | `error` |

A source is `ready` only after a successful introspection.

Scans are one pg-boss queue, `sources.scan` (policy `stately`: at most one queued and one running):
- it runs at API startup (whether or not samples are enabled), again once samples finish, on cron `*/10 * * * *`, after an upload, and on admin request;
- each run reconciles files, then introspects `pending` sources one at a time until none are left, so a source registered mid-run is still picked up.

Coordination uses Postgres advisory locks:
- the scan holds a global lock (`LOCKS.sourcesScan`, try-lock: a second runner skips);
- introspection holds a per-source advisory lock (`LOCKS.source`, `hashtext(source_id)`), and deletion takes the same lock transaction-scoped, so a delete never races an introspection.

The introspection Worker is terminated on timeout (5 minutes), and the source goes to `error: "timed out"`.

**Operation-time containment:** immediately before opening any file, introspection resolves `realpath` once and checks it is under `/data` or `/uploads` (the configured folders themselves, so a replaced `/uploads/<uuid>` directory symlink cannot move the boundary). DuckDB then attaches that resolved path, not the original one, and after attaching the path must still resolve to itself, inside a root, with the same inode. A symlink swapped after discovery or during the open is therefore refused, and the source goes to `error`.

### Introspection in a Worker
Introspection runs in a Bun Worker (`introspect-worker.ts`), one file at a time, and each job has a 5-minute timeout. Each file opens in an in-memory DuckDB instance with these settings:
- `autoinstall_known_extensions=false` and `autoload_known_extensions=false`;
- `ATTACH '<path>' AS src (READ_ONLY)`;
- then `SET enable_external_access=false` and `SET lock_configuration=true`, so nothing in the file or catalog can reach other files or the network.

Metadata comes from the attached database via:
- `duckdb_tables()` and `duckdb_columns()`;
- `duckdb_constraints()` (primary key, unique and foreign key, with `constraint_column_names` and `referenced_table`/`referenced_column_names`);
- comments.

Sampling is reproducible: `USING SAMPLE reservoir(100000 ROWS) REPEATABLE (42)`. Tables at or below 100,000 rows are read in full.

Two kinds of check are always computed exactly, because a join or hierarchy marked `sure` depends on them:
- **Uniqueness:** `count(DISTINCT col) = count(col)`, for single-column join-target candidates. These are primary key or unique columns, or `*_id`/`*_key` columns whose approximate distinct ratio is at least 0.95.
- **Hierarchy functional dependencies.** Both are full-table aggregate queries, which DuckDB runs quickly on dimension-sized tables. For tables over 5M rows, the FD checks fall back to the sample and are recorded as sampled, so the resulting inference is `unsure`.

**Type handling and the wire format:**
- Statistics are JSON. Counts and fractions are numbers.
- `min`/`max` are strings for BIGINT, HUGEINT, DECIMAL and temporal types (ISO 8601), and numbers otherwise.
- Columns of unsupported types (LIST, STRUCT, MAP, UNION, BLOB, BIT, INTERVAL) are recorded in the catalog with their type but get no statistics. Inference marks them `ignored` with a reason.
- Empty or all-null columns get `null` statistics and are inferred from their type alone.

Row counts use `count(*)` per table, which is cheap for DuckDB's columnar storage. Column statistics come from one query per table over `USING SAMPLE 100000 ROWS`:
- `approx_count_distinct`;
- null fraction;
- `min`/`max` for numeric and temporal types.

Tests assert that the file's bytes and mtime are unchanged. **Alternative:** reading the DuckDB file format directly. Rejected as brittle.

### Catalog storage and fingerprint
`source_catalogs(source_id, fingerprint, catalog jsonb, stats jsonb, introspected_at)` keeps the latest catalog per source. Statistics live separately from structure, so they never influence the fingerprint.

The fingerprint is sha256 over a canonical JSON of the structure:
- schemas, tables and columns, sorted;
- column name, type and nullability;
- primary key, unique and foreign key constraints.

Comments are excluded too, because a comment edit is not a structural change.

### Data model (migration `0002_sources_models.sql`)
- **`sources`:** `id uuid`, `location` (`data`|`uploads`), `relative_path`, `name`, `size_bytes`, `mtime`, `status` (`pending`|`ready`|`missing`|`error`), `error`, `fingerprint`, `last_scanned_at`, `created_at`. Unique on `(location, relative_path)`.
- **`source_catalogs`:** as above.
- **`models`:** `id uuid`, `name citext unique`, `description`, `current_version int`, `created_at`, `updated_at`.
- **`model_versions`:** `model_id`, `version`, `definition jsonb`, `created_by`, `created_at`, primary key `(model_id, version)`.
- **`model_version_sources`:** `model_id`, `version`, `alias`, `source_id` (foreign key to `sources`, `ON DELETE RESTRICT`), `fingerprint`, primary key `(model_id, version, alias)`.

Each version records its own immutable source bindings, so an old version always resolves to the sources it was saved with. The source set may change between versions: sources can be added or removed. A source kept from the previous version keeps its alias, and the API rejects renaming it. Deleting an upload is refused (409, naming the model) while any version of any model references it. Deleting the model, which cascades its versions, releases it.

Status (`ok`|`needs_review`) is computed on read by comparing the latest version's `model_version_sources.fingerprint` with each source's current `fingerprint` and `status`. It is not stored, so it can never go stale.

### Definition format (`packages/shared/src/models.ts`, zod)
```ts
ModelDefinition = {
  tables:      { id; ref: TableRef; role: "fact"|"dimension"|"ignored"; label; description?; inference? }[]
  dimensions:  { id; label; table: TableRef; column; kind: "text"|"number"|"date"|"boolean"; folder?; inference? }[]
  measures:    { id; label; table: TableRef; column: string|null /* null = count(*) */;
                 aggregation: "sum"|"avg"|"min"|"max"|"count"|"count_distinct";   // column null ⇒ aggregation must be "count"
                 additivity: { kind: "additive" } | { kind: "semi_additive"; over: DimensionId } | { kind: "non_additive" };
                 inference? }[]
  joins:       { id; from: { table: TableRef; columns: string[] }; to: { table: TableRef; columns: string[] }; inference? }[]   // equal, non-empty column lists
  hierarchies: { id; label; levels: DimensionId[]; inference? }[]
}
TableRef  = { alias: string; schema: string; table: string }
inference = { confidence: "sure"|"unsure"; reason: string; reviewed: boolean }
```

- Ids are deterministic slugs from the draft, such as `retail.sales.quantity` or `join:retail.sales->retail.dim_date`.
- Ids are stable across relabels, and new ids are generated client-side for added items.
- Unsure items carry `reviewed: false` until a person acts on them.
- The API rejects saving any item with `confidence: "unsure", reviewed: false` (the "unreviewed" problem).
- `inference` is kept on saved items, so the UI can still show what was guessed.

### Saving a version
Create and update run in one transaction:

1. `SELECT … FOR UPDATE` on the model row. For an update, compare `expectedVersion` with `current_version` and return 409 if they differ.
2. Read each bound source together with its catalog in a single statement. Every source must be `ready`; otherwise return 400 with a problem naming the source.
3. Validate the definition against exactly those catalogs.
4. Insert the version and its `model_version_sources`, with the fingerprints read in step 2.
5. Update `models.current_version`.

A concurrent introspection that commits after step 2 changes a fingerprint. The model then reads as `needs_review`, which is correct: it was validated against the previous structure. Concurrent saves serialise on the row lock, and the loser gets 409.

**Aliases:** the default is the source file's base name, lowercased. Every run of characters outside `[a-z0-9_]` becomes `_`, and a leading digit is prefixed with `s_`. Collisions get `_2`, `_3`, and so on. For example, `Sales 2024.duckdb` becomes `sales_2024`. The API validates user-supplied aliases against `^[a-z][a-z0-9_]{0,62}$`.

### Inference rules (`infer.ts`)
The draft is deterministic: the input catalogs are sorted and there is no randomness. The spec's rules are implemented as ordered heuristics:

1. **Relationships.** Every declared foreign key is a candidate relationship, `sure`, with reason "declared foreign key". For each `*_id`/`*_key` column that is not part of a declared foreign key, the engine looks for a single-column target with the same name and a compatible type. The target must be a primary key, a unique key, or verified unique in stats, in any selected source. A table's own key never matches itself.
   - **Target choice:** a target in the same source wins. Otherwise, if exactly one source has a target, it is used. If several do, the alias that sorts first is chosen.
   - Name-matched relationships are `unsure`. Their reason names the match and any alternatives that were passed over.
2. **Table roles.**
   - A table with outgoing relationships is a `fact` if it has at least one numeric non-key column, or if no relationship points at it. Otherwise it is a snowflaked `dimension`, `unsure`.
   - A table with no outgoing relationships that some relationship points at is a `dimension`.
   - A table with neither is a `dimension`, `unsure`, with reason "no relationships found".
   - A role is `sure` only when every relationship that decided it is declared.
   - Name prefixes (`fact_`, `fct_`, `dim_`, `d_`) only break ties.
3. **Joins from relationships.** A relationship becomes a semantic join only when its target is a dimension.
   - A relationship from a fact to another fact is a different-grain link, not a join. Examples are `returns.sales_line_id → sales` and `page_events.session_id → sessions`.
   - Joining across a different-grain link would double-count, so its column becomes a degenerate dimension on the referencing fact instead. The reason "links to fact <t>; facts are combined through shared dimensions, not joined" is recorded.
   - Facts are combined through the dimensions they share. This is the query engine's multi-pass design.
4. **Columns.** Join key columns are hidden from the field tree.
   - Name patterns meaning "not a measure":
     - `(^|_)(year|yr)$`, `_code$`, `postal`, `zip`, `_id$`, `_key$`, `_number$`, `phone`;
     - plus integer columns verified unique.
   - Dimension-table columns all become dimensions. The kind comes from the type: VARCHAR is `text`; integer, decimal and double are `number`; DATE and TIMESTAMP are `date`; BOOLEAN is `boolean`. Unsupported types are ignored.
   - Price-like numeric columns in dimension tables also get an `avg` measure with additivity `non_additive`, `unsure` (for example `dim_product.list_price`). Price-like means the name matches `price|rate|ratio|pct|percent|avg|average`.
   - Fact-table numerics:
     - "not a measure" numerics become dimensions;
     - price-like ones become `avg` measures with `non_additive` additivity, `unsure`, with reason "looks non-additive";
     - the rest become `sum` measures, `additive`, `sure`.
   - Other fact columns become dimensions.
   - Every fact gets `<Fact label> count` (`count`, `column: null`, `additive`), `sure`. This includes snapshot facts.
5. **Semi-additivity.** A fact is snapshot-style when its name matches `snapshot|inventory|balance`, or when it has columns matching `on_hand|balance|on_order|level`. Its `sum` measures (not its row count) become `semi_additive`, `unsure`, with reason "snapshot-style fact".
   - `over` is the dimension id of the date to aggregate across. Candidates are taken in this order:
     1. the DATE-typed dimension of a joined table that has one (for `inventory_snapshots`, `dim_date.full_date` via `date_key`);
     2. else the fact's own DATE column.
   - With several candidates, the first in that order (then by name) wins, and the reason lists the others.
   - With none, the measure becomes `non_additive`, `unsure`, with reason "snapshot without a date".
6. **Hierarchies.**
   - **Calendar:** in a table with a DATE column and `year`/`quarter`/`month` columns, the hierarchy is `year > quarter > month > <date column>`, `sure`. Its semantics are known, so no FD check is needed.
     - Quarter and month are periodic, so they only identify a period when qualified by their ancestors. The definition records `qualified: true`, which tells the query engine to group by every ancestor level when drilling, so that Q1 2024 ≠ Q1 2025.
   - **Other chains:** `category > subcategory > (product|item|name)` and `country > region|state > city > (store|name)`. Matching is suffix-insensitive and needs at least 2 levels.
     - Each adjacent pair must pass the ancestor-qualified dependency check: `(child, ancestors of parent) → parent`.
     - The checks are computed exactly at introspection and stored in `stats.dependencies`.
     - A chain whose checks are all exact and pass is `sure`. A chain checked on a sample is `unsure`. A failing chain is dropped.

The hierarchy shape gains `qualified?: boolean`.

6. **Labels.** Labels are humanised (`unit_price` becomes "Unit price"), and the table comment is used as a description when present.

FD and uniqueness checks run during introspection for candidates matched by these name rules, which keeps inference a pure function of `Catalog + Stats`.

### Validation (`packages/catalog/src/validate.ts`, browser-safe)
`validate(definition, catalogs) => Problem[]` is pure, has no DuckDB import, and is exported as `@quackui/catalog/validate` so the web app can bundle it. It checks:

- **References:** sources, tables and columns exist, and ids are unique across all items. Each table ref appears once in `tables`. No dimension, measure or join uses an `ignored` table.
- **Kinds:** a dimension's kind is compatible with its column type. `sum`/`avg` apply only to numeric columns. `column: null` is allowed only with `count`. `semi_additive.over` must reference a `date` dimension reachable from the measure's table through joins, or on that table.
- **Joins:**
  - column lists are non-empty and of equal length, with pairwise compatible types;
  - the target is a `dimension` table;
  - the target columns must be the target's primary key or a unique key, or for one column, verified unique in stats. This guarantees many-to-one;
  - no cycles;
  - no table reaches the same dimension table by two distinct paths (DFS over the join graph).
- **Hierarchies:** levels exist, there are at least 2, and all are on the same table or on tables joined many-to-one in coarse-to-fine order.
- **Overall:** at least one measure, and no `unsure` item with `reviewed: false`.

### API
| Method | Path | Access |
|---|---|---|
| GET | `/api/sources` | viewer |
| GET | `/api/sources/:id` | viewer (catalog + stats) |
| POST | `/api/sources/scan` | admin (enqueue, returns 202) |
| POST | `/api/sources/upload?name=` | admin (raw body stream) |
| DELETE | `/api/sources/:id` | admin (uploads only) |
| POST | `/api/models/draft` | admin (`{sources:[{sourceId, alias}]}` returns draft definition) |
| GET | `/api/models` | viewer (with computed status) |
| POST | `/api/models` | admin (name, description, sources, definition; creates v1) |
| GET | `/api/models/:id` | viewer (current version, status, breakage) |
| GET | `/api/models/:id/versions` | viewer (history: number, author, time) |
| GET | `/api/models/:id/versions/:n` | viewer |
| PUT | `/api/models/:id` | admin (new version; `expectedVersion` for optimistic concurrency, 409 if stale) |
| DELETE | `/api/models/:id` | admin |

**Upload** takes a raw request body (not multipart), so it streams straight to disk:
1. The name comes from the `name` query parameter. It is sanitised to `[A-Za-z0-9._ -]`, at most 200 characters, with a `.duckdb` extension enforced.
2. The body streams to `/uploads/.incoming/<uuid>`, counting bytes, and is aborted with 413 past the limit.
3. It is validated by the `DUCK` header plus a read-only open in the Worker.
4. In one transaction the source row is inserted (`pending`), and the file is renamed to `/uploads/<uuid>/<name>`. If the rename fails, the transaction rolls back. If the insert fails, the temp file is deleted.
5. An introspection is queued.

The startup sweep deletes only `.incoming` files older than one hour, so another instance's in-flight upload is untouched.

**The limit applies at both hops.**
- `QUACKUI_MAX_UPLOAD_MB` (default 2048) sets `maxRequestBodySize` on the API server and on the public web server (`apps/web/server.ts`, which currently uses Bun's default).
- Compose passes the variable to both services.
- The web proxy already streams request bodies.

### Packaging
- `packages/catalog` is added to both Dockerfiles' copy lists: the api image needs it, and the web build needs `@quackui/catalog/validate`.
- The browser-safe subpath imports only `packages/shared`.

### Web
- **Sources:** a list plus a detail view with a table tree on the left and a column grid on the right.
- **Models:** a list, a detail view (field tree, joins, versions) and a wizard.
  1. Pick sources and set aliases.
  2. Review: an "Needs your review (n)" panel first, then tabs for Tables, Dimensions, Measures, Joins and Hierarchies. Inline edit is done with selects.
  3. Name and save.
- Validation problems from the shared `validate` show inline. The field tree component is built to be reused by the report builder.

**API client changes:**
- `ApiError` keeps the server's `details` (validation problems) so they can be shown per item.
- A raw-body upload helper uses `XMLHttpRequest` for progress events.

**Live updates:** the Sources list refetches every 2 s while a scan is running or any source is `pending`, then stops. A scan's state is exposed as `GET /api/sources` → `{ sources, scanning }`. `scanning` comes from a one-row `source_scan_state` table (migration `0003`): it is true from the moment a scan is requested until a run that started after that request finishes, on any instance, bounded to 15 minutes so a lost job cannot make the UI poll forever.

## Risks / Trade-offs

- **[Writer holds the file lock]** A DuckDB file opened for writing by another process cannot be attached. → Mark the source `error` with "file is in use". The next scan retries.
- **[Large files make stats slow]** → Sampled statistics, one query per table, a per-job timeout, and introspection only when size or mtime changes.
- **[Heuristics misclassify]** → That is exactly what `unsure` plus mandatory review is for. The sample edge cases are encoded as tests.
- **[Concurrent model edits]** → `expectedVersion` gives optimistic concurrency, and the version insert is under a primary key.
- **[Upload fills disk]** → Size limit, cleanup of temp files on failure, and `.incoming` swept at startup.
- **[Malicious DuckDB file]** → Read-only attach, extension autoload off, external access off, configuration locked, and only catalog queries run.

## Migration Plan

Migrations `0002` and `0003` are additive. The first scan after deploy registers existing `/data` files, including the samples. Rolling back the code leaves the unused tables in place.
