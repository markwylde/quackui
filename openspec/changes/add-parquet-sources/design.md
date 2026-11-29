# Design

## Context

Sources are opened in two places, both in Workers with a private in-memory DuckDB: introspection (`packages/catalog/src/introspect.ts`) and the query worker (`apps/api/src/query/worker.ts`). Both `ATTACH ... (READ_ONLY)`, then set `enable_external_access = false` and lock the configuration. An attached DuckDB file is held open, but Parquet is reopened by path on every scan, so switching external access off would block it. Everything above this layer addresses tables as `alias.schema.table`.

The behaviour relied on below was tested against the pinned `@duckdb/node-api` 2.0.1-r.1.

## Goals / Non-Goals

**Goals:** Parquet fits under the existing `alias.schema.table` addressing, so models, SQL generation and security need no change; the sandbox is no weaker.

**Non-Goals:** a general pluggable source-format framework; a stored `format` column.

## Decisions

### D1. A Parquet source is a view in an attached in-memory database

`ATTACH ':memory:' AS <alias>`, then `CREATE VIEW <alias>.main.<table> AS SELECT * FROM read_parquet(<path>, hive_partitioning = false)`. Filter and projection pushdown keep working and nothing is copied. Loading into a table was rejected: it would hit the query memory limit and reread the file for each query.

Hive partitioning is off, so a folder named `year=2024` never invents a column.

### D2. One shared function opens sources, in a fixed order

`openSources(con, sources)` in `packages/catalog` replaces `attachReadOnly` plus the two copies of the `SET` statements, for introspection, probing and querying:

1. resolve each path and check containment, then detect the format (D3);
2. attach DuckDB files read-only, with the existing post-attach checks, and `:memory:` for each Parquet source;
3. `SET allowed_paths` to the resolved Parquet paths, read the setting back and require it to equal exactly those paths;
4. `SET enable_external_access = false`;
5. create the views, so binding is already sandboxed;
6. `SET lock_configuration = true`.

`allowed_paths` is canonicalised when set and each access is canonicalised when made. A file or parent folder swapped for a symlink is therefore refused at access time. The read-back in step 3 covers a swap before the setting is applied. With no Parquet source, `allowed_paths` is not set.

`allowed_paths` grants writing as well as reading: `COPY ... TO` with `USE_TMP_FILE false` can overwrite an allowed file. So the query worker prepares its one statement and refuses to run it unless DuckDB reports its type as `SELECT`. All SQL is generated from validated specs, so this is defence in depth; a `SELECT` cannot write a file.

Rejected: opening the file ourselves and passing `/proc/self/fd/N`. DuckDB canonicalises it back to the real path, so it adds nothing, and a terminated Worker would leak descriptors.

### D3. Format is decided by contents

`detectFormat(path)` returns `duckdb` (`DUCK` at bytes 8–11), `parquet` (`PAR1` as both first and last four bytes, at least 12 bytes) or null. DuckDB is tested first. Requiring the footer means a file still being copied in is not picked up until it is complete. Parquet with an encrypted footer (`PARE`) is not detected. Parquet with a plaintext footer but encrypted columns is detected and then fails to read: an upload is rejected, because probing reads a row as well as the footer, and a data-folder file becomes an `error` source. Discovery also requires the extension to match the format; opening relies on contents only, since incoming uploads have no extension.

### D4. Glob characters are refused

DuckDB treats `*`, `?` and `[` in `read_parquet` paths as patterns, and escaped patterns are refused by `allowed_paths`. A Parquet file whose resolved path contains one is registered, with status `error` and a message saying to rename it. The sandbox already prevents such a pattern reading other files. Upload names are sanitised, so this affects only the data folder.

### D5. Table name

`defaultAlias(basename)` with the Parquet extension stripped: `Sales 2024.parquet` becomes `main.sales_2024`. `defaultAlias` lowercases, turns each run of other characters into one underscore, trims underscores, falls back to `source` when nothing is left, prefixes `s_` when the first character is not a letter and truncates to 63 characters, so `2024.parquet` becomes `s_2024`. The name comes from the registered path, not a symlink's target, so introspection and queries always agree. Renaming a file makes a new source, as for DuckDB files.

### D6. Introspection includes views only for Parquet

DuckDB files continue to list tables only. For Parquet, the structure is read from the one view. There are no constraints or comments and every column is nullable. Existing statistics already find unique candidate keys, which inference uses to propose joins.

### D7. Upload naming

The name is finalised after the body arrives and the format is known: an allowed extension for that format is kept, otherwise the format's extension is appended (`x.csv` → `x.csv.duckdb`; Parquet content named `data.duckdb` → `data.duckdb.parquet`).

## Risks / Trade-offs

- [A Parquet file is replaced while a query runs] → as for DuckDB files, a single query is not cached when the file's size or modification time changed while it ran, and a batch also compares inode, device and change time; DuckDB fails the read if the layout no longer fits.
- [A swap in the instant between DuckDB's check and its open] → needs write access to the data folder and perfect timing; DuckDB attach has a comparable window.
- [Large Parquet files introspect more slowly than DuckDB tables] → the same five-minute timeout and 100,000-row sampling apply.
- [No declared keys, so fewer automatic joins] → inference uses measured uniqueness; joins can be declared by hand.
- [Reads enabled by `allowed_paths`] → the list holds only contained, resolved files of the query's own model.

## Migration Plan

Deploy normally. Existing `.parquet` files in the data folder appear at the next scan. On rollback, Parquet sources become `missing` at the next scan and models on them cannot run until upgraded again.
