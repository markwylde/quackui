# Design

## Context

Every source today is a file (`sources.location` is `data` or `uploads`; format comes from the file name). Workers open sources through `openSources()` in `packages/catalog`, which attaches DuckDB files `READ_ONLY` and Parquet/CSV files as views, then seals the instance (`enable_external_access = false`, `lock_configuration = true`). Introspection, structure checks and queries all run in throwaway in-memory DuckDB instances inside Workers. The query cache key and batch stability checks use file identity (`stat` of the file and its WAL). Secrets elsewhere (delivery destinations, embed apps) are sealed with `SecretBox` (AES-256-GCM keyed by `QUACKUI_SECRET_KEY`, with the row id and field name as associated data).

DuckDB's first-party `postgres` extension was tested against the bundled DuckDB (v2.0.1) before writing this:

- `ATTACH '<libpq dsn>' AS x (TYPE postgres, READ_ONLY)` works, and keeps working after the instance is sealed, including `postgres_query`. After sealing, a new Postgres `ATTACH` is refused ("Attaching Postgres databases is disabled through configuration"), and writes through the attachment are refused.
- `options='-c default_transaction_read_only=on -c statement_timeout=N'` in the DSN is honoured: `postgres_execute(..., 'CREATE TABLE ...')` fails with "read-only transaction", and long statements are cancelled server-side ("canceling statement due to statement timeout").
- Connection errors echo the whole DSN, **password included** ("Unable to connect to Postgres at \"host=... password=...\""). They must never be shown or logged raw.
- Postgres views show up in `duckdb_tables()` of the attached catalog, and system schemas (`pg_catalog`, `information_schema`) are listed too.

## Goals / Non-Goals

**Goals:**
- Live Postgres sources that plug into the existing source → catalog → model → query pipeline with as little special-casing as possible.
- Credentials that can't leak through the API, logs, errors or the audit log.
- Read-only, time-bounded access whose limits are enforced by the Postgres server too, not only by QuackUI.

**Non-Goals:**
- Scheduled extracts (copying Postgres tables into DuckDB files on a schedule). See D1.
- Other databases (MySQL, SQL Server…), even though DuckDB has extensions for some.
- Client certificates, custom CA bundles, `verify-ca`, SSH tunnels, IAM auth, multi-host DSNs, or arbitrary libpq parameters/connection strings.
- Pushing row security down as Postgres RLS; QuackUI's own row security applies in the query, as for files.
- Change detection for Postgres data (cache invalidation on data change), and refreshing statistics when only data changes.
- A host allow-list. Adding sources is admin-only; see Risks.

## Decisions

### D1. Live queries via `ATTACH`, not scheduled extracts

The trusted issue comment settles on `ATTACH` as the simplest route. Live attach reuses the whole existing sandbox and query path: the attached catalog looks like any other DuckDB catalog to the compiler, filters and aggregates are pushed into Postgres by the extension where it can, and results are always current.

Alternative: **scheduled extracts** into a managed DuckDB file under `/uploads`. Fast and isolated from the production database at query time, but it needs a scheduler, storage management, partial-failure handling and staleness UI, and duplicates data that may be large or sensitive. It can be added later as an option of a Postgres source without changing this design (an extract would just be another file source owned by it).

### D2. Storage: a `postgres` location plus a `postgres_connections` table

Migration `0025_postgres_sources.sql`:
- `ALTER TYPE source_location ADD VALUE 'postgres'` (allowed in a transaction since PG 12 as long as the value isn't used in it).
- `postgres_connections(source_id uuid PK → sources ON DELETE CASCADE, host text, port int, database text, username text, ssl_mode text, schemas text[] NOT NULL DEFAULT '{}', password_sealed text NOT NULL, version int NOT NULL DEFAULT 1, updated_at timestamptz)`.
- A unique index on `lower(relative_path) WHERE location = 'postgres'` (case-insensitive names).

A Postgres source row has `location = 'postgres'`, `relative_path = name`, and null size/mtime. A rename updates both `relative_path` and `name`. The format is derived by a `formatOf(row)` helper (`postgres` for that location, `formatOfName` otherwise), and every `formatOfName(row.relative_path)` call site on rows (CSV settings, detail, query loading, scans) switches to it, so a Postgres source named `budget.csv` is never treated as CSV.

`version` is bumped on every save and plays the role `csv_settings_version` plays for CSV: an introspection or structure check started with older details discards its result or error, the result cache key includes it, and batch stability re-reads it.

Alternative: store the connection in `sources` columns. Rejected: it widens a table every file row reads, and a separate table keeps the sealed secret away from the many `SELECT s.*` queries.

### D3. Credentials sealed with `SecretBox`

The password is sealed with `SecretBox` using `(source id, "postgres.password")` as associated data, so a sealed value can't be moved to another source. `SecretBox` gains feature-specific error messages (its missing/wrong-key errors currently mention destinations). The password is opened only in the API process, right before a worker that needs it is started (scan, test, query execution — not SQL previews or cache hits), and passed in the job message. No response schema has a password field; detail responses carry `passwordSet: true`.

Re-entry rules mirror destinations and apply to both edit and test-with-`sourceId`: changing host, port, database or username, or weakening TLS (`verify-full` > `require` > `prefer` > `disable`), without a new password is refused with 400 before any connection, so stored credentials can't be sent to another server.

Without `QUACKUI_SECRET_KEY`, create/edit/test answer 409 `secret_key_missing` naming the setting (admins only reach these). A scan that can't open the password marks the source `error` with a message naming the setting (visible to admins on the Sources screen); a query that can't open it answers 502 `source_unavailable` with a generic "credentials can't be read" reason, so viewers don't see server configuration.

### D4. Building the DSN safely

The DSN is built only from validated fields, never from user-supplied connection strings. Each value is quoted libpq-style (`'...'` with `\` and `'` escaped). Validation (zod, in `packages/shared`): host non-empty, ≤255, no `/`, `,`, whitespace or control characters (no Unix sockets, no multi-host); port 1–65535; database/username 1–63 chars without control characters; password non-empty ≤1024; TLS mode enum mapped to `sslmode`; schemas ≤50 names of 1–63 chars. Fixed parameters: `connect_timeout=10`, `application_name=quackui`, `passfile=/dev/null`, and `options='-c default_transaction_read_only=on -c statement_timeout=<ms> -c TimeZone=UTC'`, where `<ms>` is the operation's own timeout (query timeout or introspection timeout).

A connection whose host, port and database equal QuackUI's own `DATABASE_URL` is refused before connecting, so a typo or a curious admin can't expose QuackUI's own tables (sessions, sealed secrets) through a model.

The API image is checked for `ca-certificates` (needed for `verify-full` against managed services); it is installed in the Dockerfile if missing.

### D5. Error redaction and categories

All errors from attaching or querying a Postgres source go through `postgresError(e, password)` in `packages/catalog`, which maps known libpq/server messages to a category — `host_not_found`, `connection_refused`, `timeout`, `auth_failed`, `database_not_found`, `tls_failed`, `permission_denied`, `statement_timeout`, `unavailable` — and returns only the category's fixed sentence. Raw text is never returned, so neither the DSN nor the password in any escaping can leak through it; as a second line, every string leaving a worker for a Postgres job is checked for the raw and libpq-escaped password and replaced by the generic sentence if found. Worker `onerror` and timeout paths for Postgres jobs report only categories.

In the query worker, `statement_timeout` maps to the existing `cancelled`/timeout path, so the API answers 504 `query_timeout` regardless of whether Postgres or the worker timer fires first. Other Postgres failures map to a new worker code `source_unavailable` → 502 `source_unavailable` with the alias (when the error can be attributed: with one Postgres attachment always; with several, the alias is omitted) and category. Metrics record it as outcome `error`. `source_unavailable` is not a per-block error, so it aborts a batch; report runs record it per block as they do other query errors.

### D6. The extension: installed at build time, loaded from a fixed directory

Workers keep `autoinstall_known_extensions` and `autoload_known_extensions` off. When a job includes a Postgres source, `openSources` sets `extension_directory` to `QUACKUI_DUCKDB_EXTENSION_DIR` and runs `LOAD postgres` before any ATTACH and before sealing. A missing extension gives a clear error ("Postgres support isn't installed in this QuackUI image") on that source only. Instances without Postgres sources never load the extension.

`scripts/duckdb-extensions.ts` runs `INSTALL postgres` into the directory, skipping it when already present. The API Dockerfile copies and runs it at build time into `/opt/quackui/duckdb-extensions` (readable by the runtime user) and sets the variable. `scripts/test.sh` runs it (through Docker) into a gitignored `.duckdb-extensions/` before tests; CI runs it after `bun install`; `compose.dev.yml` runs it on start and sets the variable; `docker-compose.yml` documents it in the shared env.

Alternative: `INSTALL` at runtime on first use. Rejected: needs outbound internet from the API container at runtime and writes to a cache directory the unprivileged user may not own.

### D7. Opening a Postgres source in `openSources`

`SourceFile` becomes a union: the existing file variant, and `{ kind: "postgres", alias, connection, password, timeoutMs }`. For Postgres sources, `openSources` loads the extension, attaches with `(TYPE postgres, READ_ONLY)` — never the `SCHEMA` option, which would remap a schema to `main` and change table identities when the selection changes — then seals as today. Order: attach files, attach Postgres, `allowed_paths`, `enable_external_access = false`, views, `lock_configuration = true`. Unselected schemas stay attached but are not catalogued; models can only reference catalogued tables, so compiled SQL never reaches them.

`postgres_query`/`postgres_execute` exist once the extension is loaded. Compiled SQL never calls them (compiler and formula functions are allow-listed; a test pins this), and the remote session is read-only and time-bounded anyway.

### D8. Introspection of Postgres sources

Relations come from Postgres's own catalog, read with fixed, parameterless SQL through `postgres_query('src', ...)` and filtered in JS (no names are interpolated into nested SQL): `pg_class` (`relkind` in `r`, `p`, `v`, `m`; partitions of a partitioned table, `relispartition`, are skipped), `pg_namespace`, `has_table_privilege(oid, 'SELECT')`, `pg_constraint` (p/u/f), `pg_description`. Excluded: `pg_catalog`, `information_schema`, `pg_toast`, `pg_temp_*`/`pg_toast_temp_*`, and unselected schemas. Columns and their DuckDB types come from `duckdb_columns()` of the attachment for the chosen relations (falling back to reading the relation's result columns via `DESCRIBE` for any the extension doesn't list, such as materialized views). Foreign keys to relations outside the catalog are dropped.

Statistics: row count = `SELECT count(*) FROM (SELECT 1 FROM rel LIMIT 1000001)`; if it hits the cap, `pg_class.reltuples` is used (≥ 1,000,001). Column statistics read `SELECT * FROM rel LIMIT 100000` into a temporary in-memory table, so a large relation is never pulled whole; `stats.sampled` is true only when the relation has more rows than were read. `unique` comes from declared primary/unique keys; for an un-sampled relation (every row read) the existing exact check also applies. Dependency checks run on the same rows and are inexact when sampled. Columns whose kind is unsupported skip min/max/distinct.

### D9. Scans and refresh

`reconcile` handles Postgres rows without touching the filesystem: it updates `last_scanned_at`, moves `error` and outdated-evidence `ready` rows to `pending` (as it does for files), and leaves `ready` ones alone. `checkStructures` includes every `ready` Postgres source on each scan: a structure read with a 30-second timeout compared with the fingerprint. Same → nothing; different → `pending` → introspected; failure → stays `ready` and a warning is logged (a transient outage must not block every model for ten minutes; queries surface it as 502 meanwhile). Introspection failures put the source in `error` with the category; the next scan's reconcile retries it. Every outcome is discarded when `postgres_connections.version` changed since the job started.

### D10. Query execution, cache and batch stability

`QueryService.load` records each Postgres binding (connection fields and version, no password). `executeIn` opens the passwords and builds attachments with `timeoutMs` = remaining query time. The existing worker timeout still terminates the worker; the server-side `statement_timeout` makes Postgres stop too, and a cancel interrupts DuckDB, which cancels the remote statement (tested).

`fileState` (cache key) contributes `["postgres", id, version]` for Postgres sources instead of file identity. `batchSourceState` re-reads `version` from `postgres_connections` on each check, so an edit mid-batch yields 409 `source_changed`; data changes in Postgres don't.

**Cancel.** DuckDB's interrupt does not reach libpq, so an aborted query would keep running on the server until its statement timeout. Each query run tags its Postgres sessions with `application_name=quackui-<run id>`; on abort or timeout the API, in a short-lived worker, connects with the same credentials and calls `pg_cancel_backend` on the sessions with that tag (a role may cancel its own sessions). The run's worker gets a longer grace before it is terminated, so the cancel can land.

### D11. API

- `POST /api/sources/postgres` — create: validate, own-database check, connect and count tables, then insert source + connection and audit `source.postgres.create` in one transaction; request a scan, returning `scanWarning` if it can't be queued.
- `PUT /api/sources/:id/postgres` — edit: re-entry rules, connect first, update, bump version, `pending`, audit `source.postgres.update` with changed field names only, request a scan.
- `POST /api/sources/postgres/test` — test: optional `sourceId` (re-entry rules), returns `{ ok: true, tables }` or `{ ok: false, category, message }`; audited `source.postgres.test` with outcome via `recordAuditQuietly`, like `destination.test`.
- `DELETE /api/sources/:id` — allowed for `uploads` and `postgres`; the upload directory is removed only for uploads; audit `source.delete`.
- `PUT /api/sources/:id/csv-settings` — refuses non-CSV by `formatOf(row)`.
- `GET /api/sources/:id` — adds `postgres: { host, port, database, username, sslMode, schemas, passwordSet }` for admins (and for tokens only with `admin:read`), `null` otherwise.

Token scopes: the three new routes need `admin:write`. Create/edit/test handlers raise the route's `idleTimeout` above the connect timeout so slow hosts get their category instead of a dropped connection. All via `handler()` with zod schemas in `packages/shared`.

### D12. Web

File › Sources: an admin **Add Postgres…** action opens a dialog (name, host, port, database, username, password, TLS mode, schemas as a comma/line list) with **Test connection** and **Save**; editing shows "password set" and asks for the password when a field that needs it changes. The tree gets a top-level `postgres/` folder after `uploads/` (count, no size). Location helpers (`sourceWhere`, palette, field-tree folders, source document) learn `postgres`: no size, location `postgres`, connection details with **Edit**/**Delete** for admins, Postgres-specific error and delete copy. Source pickers group them under `postgres/`. Browser commands `sources.postgres.create/update/test` are added, `sources.delete` describes both kinds, and the coverage manifest is updated.

## Risks / Trade-offs

- [Heavy reports load the production database] → read-only role advice in docs, server-side `statement_timeout`, existing concurrency limiter; extracts remain the future escape hatch.
- [Stale cached results up to the TTL] → stated in the spec; refreshing a report already bypasses the cache.
- [Raw errors leak the password] → categories only, plus a raw/escaped password check on everything leaving a worker; tests assert the password never appears in errors, `sources.error`, logs captured in tests, or the audit log.
- [Samples are the first rows the server returns, not a seeded reservoir] → a repeatable server-side sample needs a full scan; statistics are hints and joins rely on declared keys, so small drift between scans is accepted.
- [Statistics drift as data changes] → accepted; they refresh on structure change or edit. Join safety relies on declared keys, which don't drift.
- [Extension/DuckDB version drift] → installed by the same DuckDB package version the app uses, at build time; a mismatch fails loudly on that source only.
- [Network egress to arbitrary hosts (SSRF by admins)] → admin-only feature with `admin:write` for tokens; no Unix sockets or multi-host; QuackUI's own database refused. A host allow-list is a possible follow-up.
- [Unreachable sources slow scans] → 10 s connect timeout, 30 s structure timeout per source; scans already run in the background.
- [Introspection of huge schemas] → schema selection; introspection timeout; bounded counts and samples.

## Migration Plan

Additive: a new enum value, a table and an index. Existing sources are untouched. Rolling the code back leaves `postgres` rows the old code would treat as unknown files; delete Postgres sources first to roll back cleanly. `QUACKUI_SECRET_KEY` is only required to use the new feature.
