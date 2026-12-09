# Tasks

## 1. Extension and tooling

- [x] 1.1 `packages/catalog/scripts/install-extensions.ts`: `INSTALL postgres` into `QUACKUI_DUCKDB_EXTENSION_DIR` (default `.duckdb-extensions/` in the repo, gitignored), skipping when present, using the app's `@duckdb/node-api`
- [x] 1.2 API Dockerfile installs the extension at build time into `/opt/quackui/duckdb-extensions` readable by the runtime user and sets `QUACKUI_DUCKDB_EXTENSION_DIR` (the base image already carries `ca-certificates`)
- [x] 1.3 `scripts/test.sh` (through Docker), `compose.test.yml` and CI install the extension before tests and pass the directory; tests use a separate database on the test Postgres as the Postgres source
- [x] 1.4 `compose.dev.yml` installs the extension and sets the variable; `docker-compose.yml` documents it; `.env.example`/README document Postgres sources with read-only-role advice
- [x] 1.5 Config: `QUACKUI_DUCKDB_EXTENSION_DIR` parsed in `apps/api/src/config.ts`; own-database identity (host, port, database) derived from `DATABASE_URL`

## 2. Shared contracts

- [x] 2.1 `SourceLocation` and `SourceFormat` gain `postgres`; `PostgresConnectionSchema` with the validation in design D4 and a name schema (1–100, no `/` or line breaks)
- [x] 2.2 Create/update/test request schemas, test response schema, `SourceDetailResponseSchema.postgres` (`passwordSet`, no password)
- [x] 2.3 Audit actions `source.postgres.create`, `source.postgres.update`, `source.postgres.test` in `packages/shared` and labels in the web audit page
- [x] 2.4 Unit tests for the schemas (socket path, host list, whitespace, ports, empty password, TLS enum, schemas)

## 3. Catalog

- [x] 3.1 `SourceFile` union with a Postgres variant; libpq DSN builder with quoting and the fixed parameters (connect timeout, application name, passfile, read-only, statement timeout, UTC)
- [x] 3.2 `postgresError()` categories (incl. `statement_timeout`) with fixed sentences; password scrub (raw and libpq-escaped) for any text leaving a Postgres job
- [x] 3.3 `openSources` loads the extension from the configured directory and attaches Postgres sources `READ_ONLY` (no `SCHEMA` option) before sealing; missing extension → clear error
- [x] 3.4 Postgres introspection, structure and probe: relations from the Postgres catalog with fixed SQL filtered in JS (tables, partitioned tables, views, materialized views; privilege filter; system and unselected schemas excluded; partitions skipped), keys and comments, cross-schema FKs dropped, bounded counts with estimate fallback, sampled statistics only when the relation is larger than the sample, uniqueness from keys or complete reads, unsupported kinds skipped
- [x] 3.5 Catalog tests against a test database: PK/FK/unique/comments, views and materialized views, partitioned table, schema selection keeps schema names, system schemas excluded, unreadable table skipped, unsupported types (jsonb, arrays, uuid, enum) marked or handled, large-table sampling and no false uniqueness (small `LIMIT` override in tests), fingerprint stable on data change and changed on structure change, writes and new attaches refused after sealing, statement timeout enforced, UTC session, DSN quoting of awkward values, errors redacted for wrong password containing `'` and `\`, unknown host, missing extension

## 4. API

- [x] 4.1 Migration `0025_postgres_sources.sql`: enum value, `postgres_connections`, case-insensitive name index
- [x] 4.2 Repo helpers: `formatOf(row)` replacing `formatOfName(row.relative_path)` on rows (detail, CSV settings, query loading, scans, models routes types); load connection; seal/open the password with `SecretBox`, which gains feature-specific messages
- [x] 4.3 Sources service: reconcile handles Postgres rows (last scanned, `error`/outdated evidence → pending); structure checks for ready Postgres sources (failure → stays ready, logged); introspection with the opened password; every outcome discarded when the connection version changed; wire `SecretBox` and extension dir from `main.ts`
- [x] 4.4 Routes: create, edit, test (re-entry rules on edit and test, own-database refusal, connect-first, rename, version bump, scan request with `scanWarning`, raised `idleTimeout`), delete for Postgres sources (no directory removal), CSV settings refused by format, detail with connection for admins only; audit entries without secrets (`recordAuditQuietly` for tests)
- [x] 4.5 Token scopes: new routes need `admin:write`; connection details in `GET /api/sources/:id` need `admin:read` for tokens
- [x] 4.6 Query service: Postgres bindings in `load`; passwords opened only in `executeIn`; statement timeout → 504; other Postgres failures → 502 `source_unavailable` (metrics outcome `error`, aborts batches); cache key uses the connection version; batch stability re-reads it
- [x] 4.7 API tests (`apps/api/test/postgres.test.ts`): roles and token scopes, create/test/edit/delete flows, duplicate name ignoring case, own database refused, unknown schema, re-entry rules on edit and test, edit during introspection discards, missing key, password never in any response or the audit log and sealed at rest, viewer sees no connection details, CSV settings refused on a Postgres source named `.csv`, delete refused while a model uses it, live query matching the database, row security, timeout → 504 with the remote statement stopped, server down → 502 with category, cache keyed by connection version, data change visible with refresh, structure change re-read, structure check failure keeps ready, error recovers on the next scan; route manifests in access/audit tests. Row caps, cancellation, batches and report runs use the same format-agnostic paths their existing tests cover

## 5. Web

- [x] 5.1 Add/Edit Postgres dialog with Test connection and Save, "password set" on edit, re-entry and category errors shown
- [x] 5.2 Sources tree: top-level `postgres/` folder after `uploads/` (count, no size); list/preview/document show location `postgres`, no size, connection details and Edit/Delete for admins; `sourceWhere`, palette, field-tree folders and copy updated for Postgres
- [x] 5.3 Source pickers group Postgres sources under `postgres/`
- [x] 5.4 Browser commands `sources.postgres.create/update/test`; `sources.delete` describes both kinds; coverage manifest updated
- [x] 5.5 Web tests: dialog validation and submit, admin-only actions, tree folder and picker grouping, browser commands

## 6. End to end

- [x] 6.1 e2e stack gets a separate seeded Postgres database with a read-only role, reachable from the API; Playwright test adds a Postgres source (wrong password named, then connects), opens its document with tables and keys, and drafts a model from it; screenshots of the dialog and the source document (light and dark)
