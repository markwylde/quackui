# Proposal

## Why

Data that lives in PostgreSQL has to be copied into a DuckDB, Parquet or CSV file outside QuackUI before anyone can report on it (issue #52). Admins want to point QuackUI at a Postgres database and build models on it directly, without an export job to run and keep in sync.

## What Changes

- Admins can add a **Postgres source**: host, port, database, username, password, TLS mode and optionally the schemas to include. They can test the connection before saving, edit it later, and delete it when no model uses it.
- Postgres sources are **live**: queries read the database at query time through DuckDB's `postgres` extension (`ATTACH ... (TYPE postgres, READ_ONLY)`), inside the existing private, sealed, in-memory DuckDB the query worker already uses. Scheduled extracts into DuckDB files were considered and are not part of this change (see design).
- The password is **encrypted at rest** with `QUACKUI_SECRET_KEY` (the key destinations and embed apps already use), is never returned by any API or screen, and never appears in logs, errors or the audit log. Without the key, Postgres sources can't be added or queried.
- **Read-only and bounded**: QuackUI attaches the database read-only, opens every Postgres session with read-only transactions, UTC time zone and a server-side statement timeout equal to the query timeout, and cancels remote work when a query is stopped. Only single host names are accepted (no sockets or host lists) and QuackUI's own database is refused. Admins are told to use a role with only `SELECT` rights.
- **Existing limits and security apply unchanged**: row cap, result byte cap, query timeout, memory limit, concurrency limits, row-level security, column security and the result cache all work on Postgres sources exactly as on file sources.
- Postgres sources are **introspected** like files: tables and views of the chosen schemas, columns, primary/unique/foreign keys and comments, bounded row counts and statistics from a bounded sample (uniqueness only from declared keys or complete reads), and a schema fingerprint. Each scan re-checks their structure so a schema change makes models need review, as with files; a briefly unreachable server doesn't block models.
- The bundled Docker image ships the `postgres` DuckDB extension, installed at build time, so nothing is downloaded at runtime.
- File › Sources gets an **Add Postgres…** action for admins, a top-level `postgres/` folder in the tree, and connection details (without the password) on a Postgres source's preview and document for admins.

## Capabilities

### New Capabilities
- `postgres-sources`: Postgres databases as live sources — adding, testing, editing and deleting connections, encrypted credentials, read-only and time-bounded access, introspection and structure checks, and errors that never reveal credentials.

### Modified Capabilities
- `data-sources`: source access by role and the Sources screens and folder tree cover Postgres sources (admin-only add/edit/delete, connection details for admins only, a `postgres/` folder).
- `query-engine`: the sandbox may attach a model's Postgres sources read-only; the result cache key covers a Postgres source's connection version, and Postgres results are fresh only up to the cache TTL; batch source-stability checks cover a Postgres source's connection version (not its data).
- `api-tokens`: managing Postgres sources needs `admin:write`; their connection details need `admin:read`.
- `audit-log`: adding, editing, testing and deleting Postgres sources are recorded, without secrets.

## Impact

- **Database**: migration adding `postgres` to `source_location` and a `postgres_connections` table (connection fields, sealed password, connection version).
- **packages/shared**: `SourceFormat` and `SourceLocation` gain `postgres`; request/response schemas for creating, editing and testing a connection; source detail carries connection details for admins.
- **packages/catalog**: `openSources` attaches Postgres sources (extension loaded from a fixed directory, before sealing); introspection reads Postgres tables/views, keys and bounded-sample statistics; error redaction.
- **apps/api**: new source endpoints, scan/introspection of Postgres sources, query service builds Postgres attachments with the decrypted password, cache key and batch stability changes, audit events, config for the extension directory.
- **apps/web**: Sources page add/edit dialog with Test connection, tree folder, preview and document details, source pickers, browser commands.
- **Docker / CI / dev**: API image installs the DuckDB `postgres` extension at build time; tests, CI and the dev stack install it into a local directory; tests use a separate database on the existing throwaway Postgres.
- **Dependencies**: DuckDB's first-party `postgres` extension (matching the bundled DuckDB version); no new npm packages.
