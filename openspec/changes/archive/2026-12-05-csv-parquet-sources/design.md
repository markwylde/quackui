# Design

## Context

Parquet sources (archived `add-parquet-sources`) established the pattern this change reuses: `openSources()` in `packages/catalog/src/open.ts` opens every source for introspection, probing and querying; a single-file source is a view in an attached `:memory:` database; `allowed_paths` lists exactly the resolved files and `enable_external_access = false` seals the rest; the query worker runs only prepared `SELECT` statements.

CSV differs from Parquet in three ways: it has no magic bytes, no stored schema, and parsing depends on a dialect that DuckDB's sniffer guesses from a sample. Tested against the pinned `@duckdb/node-api`: `sniff_csv()` and `read_csv()` work under `allowed_paths` with external access off, and reading any other path is refused.

## Goals / Non-Goals

**Goals:** CSV fits under the existing `alias.main.table` addressing, so models, SQL generation and security need no change; the sandbox is no weaker; what queries read always matches the catalog; admins can see and correct detection.

**Non-Goals:** a pluggable format framework; importing CSV into DuckDB or Parquet; per-column type overrides; compressed or multi-file CSV.

## Decisions

### D1. A CSV source is a view over `read_csv` with a pinned dialect

As for Parquet: `ATTACH ':memory:' AS <alias>`, then `CREATE VIEW <alias>.main.<table> AS SELECT * FROM read_csv(<path>, auto_detect = false, delim, quote, escape, new_line, skip, header, columns = {...}, dateformat, timestampformat, decimal_separator, nullstr, encoding, hive_partitioning = false, filename = false)`. Hive partitioning and the filename column are switched off explicitly, so a folder named `region=eu` never invents a column.

Reading the file in place was chosen over importing it into a managed DuckDB or Parquet copy. Importing gives faster queries but adds storage, a conversion job, a second file to keep in step, and a second change-detection path. The view keeps one file, one truth, and reuses every existing mechanism (containment, refresh, cache invalidation by file state). Large CSV files are slower to query than Parquet; the README says to convert them for heavy use.

### D2. Detect once, record, read with what was recorded

Introspection runs `sniff_csv(path, <settings>)`. The result (delimiter, quote, escape, new line, skip, header, date and timestamp format, columns with types) plus the non-detected settings (decimal separator, null text, encoding) make up the **dialect**. It is stored in `source_catalogs.csv_dialect` in the same transaction as the catalog. The view in D1 is always built from a dialect with `auto_detect = false`, so:

- introspection builds the view from the freshly sniffed dialect, then counts rows and computes statistics through it, which reads the whole file and surfaces any row that does not fit a sniffed type as an `error` with a line-numbered reason. The reason is rewritten from DuckDB's message to keep only the line number, because DuckDB quotes the row and names the column, either of which column security may hide from someone who sees the source's error;
- queries pass the recorded dialect, so the columns they see are exactly the catalog's, and do not pay for sniffing;
- the refresh structure check sniffs again with the settings and compares fingerprints, as it reads a DuckDB file's structure again today.

Rejected: letting each query re-sniff. Results could disagree with the catalog, and sniffing costs a read per query.

When a recorded dialect no longer fits the file (a row that doesn't convert), DuckDB raises a conversion error naming the line. The query worker reports it with code `source_changed`; the query service answers 409 `source_not_ready` with that reason and requests a rescan, as it does for containment failures.

Sniffed values from DuckDB are normalised before storing: `(empty)` becomes the empty string, and `columns` keeps order as an array of `{name, type}`.

### D3. Settings and dialect are separate

- `sources.csv_settings jsonb NULL` — what an admin chose. Null or missing keys mean "detect". Survives rescans, file changes and `missing`, because it belongs to the source, not the catalog.
- `source_catalogs.csv_dialect jsonb NULL` — what the last successful introspection resolved. Null for DuckDB and Parquet sources.

`CsvSettingsSchema` in `packages/shared` (zod, strict) validates: `delimiter`, `quote`, `escape` are one character, not `\r` or `\n`, delimiter ≠ quote, delimiter ≠ escape; `header`, `allText` booleans; `skipRows` integer 0–1000; `nullString` ≤ 32 characters; `decimalSeparator` `"."|","`; `dateFormat`, `timestampFormat` ≤ 64 characters without line breaks; `encoding` `"utf-8"|"utf-16"|"latin-1"`. `CsvDialectSchema` (zod, strict) validates what is recorded and what queries load back from Postgres: the same character rules, `newLine` one of `\n`, `\r\n`, `\r`, at most 2,048 columns, each name 1–255 characters, each type from an allow-list of DuckDB scalar types the sniffer produces (`BOOLEAN`, `TINYINT`, `SMALLINT`, `INTEGER`, `BIGINT`, `HUGEINT`, `FLOAT`, `DOUBLE`, `DATE`, `TIME`, `TIMESTAMP`, `TIMESTAMP WITH TIME ZONE`, `VARCHAR`, plus `DECIMAL(p,s)`). A dialect that fails validation makes the query fail closed with `source_not_ready`. All values reach DuckDB as escaped string literals or integers built by `packages/catalog`, never as raw SQL. `allText` maps to `all_varchar = true` when sniffing; the recorded column types are then all `VARCHAR`.

### D4. Format detection

`SourceFormat` becomes `"duckdb" | "parquet" | "csv"`, with `SOURCE_EXTENSIONS.csv = [".csv", ".tsv"]`. `detectFormat(path)` (contents only) is unchanged and never returns `csv`. A new `fileFormat(path, name)` returns `detectFormat(path)` if not null, otherwise `"csv"` when `formatOfName(name) === "csv"`, otherwise null.

- Discovery and the uploads check in `reconcile()` require `fileFormat(path, path) === formatOfName(path)`: a Parquet file named `.csv` is not a CSV source.
- `openSources()` cannot rely on contents alone for CSV, so `SourceFile` gains `format?: SourceFormat`, `settings?: CsvSettings` (introspect, structure, probe: sniff with these) and `dialect?: CsvDialect` (queries: pin this). A CSV source with a dialect is pinned; one with neither field set is sniffed with defaults only when the caller is introspection, and the query worker refuses a CSV source without a dialect. The API passes the format derived from the registered name (`formatOfName(relative_path)`); when it says `csv`, `openSources` still runs `detectFormat` and refuses a file whose contents are DuckDB or Parquet (a swap after registration). With no format given, behaviour is as before.
- Upload: `detectFormat(tmp)` first; if null and the client name ends in `.csv`/`.tsv`, the format is `csv`; else 400 "That file is not a DuckDB database, Parquet file or CSV file (CSV files must end in .csv or .tsv)". The probe for CSV sniffs with no settings and reads the first rows.

A text file still being copied in cannot be told apart from a finished one. It is read as it is; the next scan sees the changed size and refreshes it.

### D5. Opening order

`openSources` keeps its order. CSV joins Parquet in each step: `:memory:` attach, its resolved path in `allowed_paths`, the glob-character refusal (`read_csv` globs too), and view creation after external access is off. When sniffing is needed (introspect, probe, structure), `sniff_csv` runs after the seal as well, so detection reads only the allowed file. The `SELECT`-only check in the query worker already covers writes through `allowed_paths`.

### D6. Table name

`defaultAlias` also strips `.csv` and `.tsv`, so `Budget 2025.csv` gives table `budget_2025` and the default model alias `budget_2025`. `parquetTable` is renamed `fileTable` and used for both formats. Only new sources are affected; no CSV sources exist yet.

### D7. Saving settings

`PUT /api/sources/:id/csv-settings` (admin, through `handler()`, body `{ settings: CsvSettings }`). It does not take the per-source advisory lock, which a running introspection holds for up to five minutes; it locks the row (`FOR UPDATE`) instead. 404 for unknown id, 409 when the source is not CSV; store the settings and increment `sources.csv_settings_version`; set status `pending` unless `missing`, clear `needs_refresh`; audit `source.csv_settings` with the new settings; then request a scan. Introspection reads the version before starting its worker and, in the transaction that would publish its result (or its `error`), re-reads it `FOR UPDATE`; when it changed, the result is discarded and the source stays `pending` for the scan the save requested. A model saved in the instant between is caught as a fingerprint change after the re-read, as for any changed source. A `missing` source keeps its status and uses the settings when the file returns. Returning to `pending` (rather than keeping `ready`) is deliberate: the recorded dialect no longer matches what the admin asked for, so queries answer `source_not_ready` for the few seconds the re-read takes.

### D8. Query cache

`fileState()` in the query service adds the source's `introspected_at` for CSV sources (null otherwise), so a result cached before a re-read is never served after it, even when settings change values but not the fingerprint (null text, decimal separator on a text column).

### D9. Wire shapes

- `Source.format: "duckdb" | "parquet" | "csv"`, derived from the registered name.
- `SourceDetailResponse.csv: { settings: CsvSettings; dialect: CsvDialect | null } | null`, present for CSV sources for anyone who can read the source. The wire dialect leaves out `columns` (the catalog carries them, filtered by column security), so it reveals no column a caller cannot see and no row values.

### D10. UI

- Sources list preview: a `Format` row; for CSV, the detected delimiter and header (`CSV · delimiter ; · header`), taken from the detail request the preview already makes.
- Source document: for CSV, a "CSV settings" section listing each setting with its detected value. Admins get a form: each field "Detect" by default (showing the detected value as placeholder), with a "Save and re-read" button and the API error inline. Viewers and editors see it read-only.
- Upload accepts `.csv,.tsv`. Copy that says "DuckDB or Parquet" becomes "DuckDB, Parquet or CSV". The browser upload command description says the same.

## Risks / Trade-offs

- [Large CSV queries are slow, as every query parses the file] → same timeouts and memory limits; README recommends Parquet for large data; out-of-scope import can come later.
- [Sniffer guesses wrong] → settings correct it; full-read introspection surfaces mismatches as `error` with a line number; "read every column as text" always succeeds for valid CSV.
- [File changes after introspection to something the recorded dialect can't read] → the query fails with DuckDB's reason; the next scan's structure check marks the source for re-read.
- [Introspecting a large CSV parses it several times (row count, statistics on a 100,000-row sample, uniqueness and dependency checks up to 5 million rows), and every `.csv` in the data folder is now picked up] → the five-minute timeout bounds it and the source shows `error` with the reason; README says to convert large files to Parquet. Materialising the file into a temporary table was rejected: it would need the file in memory under the worker's limits.
- [A binary file named `.csv` is read as text] → it is neither DuckDB nor Parquet by contents, so it is read as CSV; it usually becomes one odd text column or an `error`, and the admin can remove it.
- [CSV has no completeness marker] → a partial copy is read; the next scan refreshes it.
- [`allowed_paths` also permits writes] → unchanged: only prepared `SELECT` statements run.

## Migration Plan

Migration `0024_csv_sources.sql` adds `sources.csv_settings jsonb`, `sources.csv_settings_version integer NOT NULL DEFAULT 0` and `source_catalogs.csv_dialect jsonb`. Existing `.csv` files in the data folder appear at the next scan. On rollback, CSV sources become `missing` at the next scan (old code does not discover them) and models on them cannot run until upgraded again; the extra columns are ignored.
