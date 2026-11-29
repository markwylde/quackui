# Proposal

## Why

Much analytical data already exists as Parquet. Today it must be converted into a DuckDB database before QuackUI can see it, although the DuckDB engine we ship reads Parquet natively.

## What Changes

- `.parquet` files in the data folder are discovered as sources, next to DuckDB files.
- Admins can upload `.parquet` files. The kind of file is decided by its contents, not its name.
- One Parquet file is one source with exactly one table, in schema `main`, named after the file.
- Models, joins (including across sources and formats), reports, runs, alerts, exports and row and column security work on Parquet sources unchanged.
- Parquet sources run in the same sandbox as DuckDB sources: only the files of the model being queried can be read.
- UI and command wording says "DuckDB or Parquet" or "data file" where it said "DuckDB file".

Out of scope: folders, globs, partitioned or Hive datasets as one table; remote (S3/HTTP) files; encrypted Parquet; CSV and other formats; writing or converting Parquet; raising the limit of 20 sources per model.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `data-sources`: discovery, upload and introspection accept Parquet files; the shape of a Parquet source's catalog is defined.
- `query-engine`: sandboxed execution covers Parquet sources.
- `app-shell`: Home's start action is "Add a data file".

## Impact

- `packages/catalog` (discovery, introspection, opening sources), `packages/shared` (default alias), `apps/api` (upload, scan, query worker), `apps/web` (Sources, New, Home, browser command descriptions), README, e2e tests.
- No database migration, no new dependency (the Parquet reader is built into the bundled DuckDB), no API shape change.
