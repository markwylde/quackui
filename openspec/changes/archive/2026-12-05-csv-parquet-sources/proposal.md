# Proposal

## Why

Issue #51 asks for CSV and Parquet sources. Parquet shipped in #84 (`add-parquet-sources`, archived with this change). CSV is still missing: it is the most common export format, and today it must be converted into a DuckDB file before QuackUI can see it, although the bundled DuckDB reads CSV natively. Unlike DuckDB and Parquet, CSV carries no schema, so admins need to see what was detected and correct it when detection guesses wrong.

## What Changes

- `.csv` and `.tsv` files in the data folder are discovered as sources, next to DuckDB and Parquet files.
- Admins can upload CSV files. DuckDB and Parquet are still recognised by contents; a file that is neither is accepted as CSV only when its name ends in `.csv` or `.tsv`.
- One CSV file is one source with exactly one table, in schema `main`, named after the file by the same rules as a Parquet table.
- Schema detection: introspection detects the dialect (delimiter, quote, escape, header, rows skipped, date and timestamp formats) and column types. The source screens show what was detected next to the columns.
- Read settings: admins can override delimiter, quote, escape, header, rows to skip, null text, decimal separator, date format, timestamp format and encoding, or read every column as text. Saving re-reads the source.
- Queries read a CSV source with exactly the dialect and column types recorded at its last introspection, so results always match its catalog.
- CSV sources run in the same sandbox as Parquet sources: only the files of the model being queried can be read; nothing can be written.
- Containment, symlink checks and change detection (size and modification time, structure check, refresh) apply unchanged.
- UI and command wording says "DuckDB, Parquet or CSV" where it says "DuckDB or Parquet".

Out of scope: compressed CSV (`.csv.gz`), folders or globs of CSV files as one table, per-column type overrides, remote files, Excel and JSON files, converting CSV into DuckDB or Parquet, previewing settings before saving.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `data-sources`: discovery, upload and introspection accept CSV; the catalog, detection and read settings of a CSV source are defined; source screens show format and CSV settings.
- `query-engine`: sandboxed execution covers CSV sources, read with their recorded dialect; cached results follow the read settings.

## Impact

- `packages/catalog` (format detection, discovery, opening sources, introspection, CSV dialect), `packages/shared` (CSV settings schema, source format, default alias), `apps/api` (migration, upload, scan, settings endpoint, query worker and cache key), `apps/web` (Sources page, source document, upload accept list, wording, browser command), README, tests and e2e.
- One migration: `sources.csv_settings` and `source_catalogs.csv_dialect` (jsonb, nullable).
- New endpoint `PUT /api/sources/:id/csv-settings` (admin). `Source` gains `format`; source detail gains `csv`.
- No new dependency (the CSV reader is built into the bundled DuckDB).
