# Tasks

## 1. Shared contracts

- [x] 1.1 Add `CsvSettingsSchema`, `CsvDialectSchema` and `SourceFormatSchema` to `packages/shared/src/sources.ts`; add `format` to `SourceSchema` and `csv` to `SourceDetailResponseSchema`; add `UpdateCsvSettingsRequestSchema`; the wire dialect omits columns; `CsvDialectSchema` allow-lists types and bounds names
- [x] 1.2 `defaultAlias` strips `.csv` and `.tsv`
- [x] 1.3 Unit tests for settings validation (lengths, line breaks, equal characters, ranges) and `defaultAlias`

## 2. Catalog: format and opening

- [x] 2.1 `SourceFormat` gains `csv`; `SOURCE_EXTENSIONS.csv`; `formatOfName` handles it; add `fileFormat(path, name)`
- [x] 2.2 Discovery registers `.csv`/`.tsv` files whose contents are not DuckDB or Parquet
- [x] 2.3 `SourceFile` gains `format`, `settings` and `dialect`; `openSources` resolves CSV (glob refusal, contents not DuckDB/Parquet), attaches `:memory:`, adds it to `allowed_paths`, and creates the pinned `read_csv` view (hive partitioning and filename off) after sealing
- [x] 2.4 `sniffCsv(con, path, settings)` returning a normalised `CsvDialect`, run after the seal; SQL literals built only from validated values
- [x] 2.5 Rename `parquetTable` to `fileTable`
- [x] 2.6 `introspect`, `structure` and `probe` accept settings, sniff CSV, and `introspect` returns the dialect
- [x] 2.7 Catalog tests: discovery filters, types detected, semicolon/quoted, no header, settings (decimal, header, all text, skip, null), row that doesn't fit → error, pattern characters, symlink escape, other files unreadable, file unchanged, fingerprint data-only vs structural

## 3. API

- [x] 3.1 Migration `0024_csv_sources.sql`: `sources.csv_settings`, `sources.csv_settings_version`, `source_catalogs.csv_dialect`
- [x] 3.2 `SourceRow`/`toSource` carry `format`; source detail returns `csv`
- [x] 3.3 Scan: uploads check uses `fileFormat`; workers get format and settings; introspection stores the dialect with the catalog, and discards its result or error when the settings version changed meanwhile
- [x] 3.4 Upload accepts CSV by name when contents are neither format; CSV probe; error wording with a CSV branch in the probe failure message
- [x] 3.5 `PUT /api/sources/:id/csv-settings` (admin, 404/409/400, row lock without the advisory lock, version bump, pending, audit, scan request)
- [x] 3.6 Query service passes format and recorded dialect to the worker; `fileState` includes `introspected_at` for CSV; a missing or invalid dialect fails closed; CSV conversion errors map to 409 `source_not_ready` with the reason and request a rescan
- [x] 3.7 API tests: discovery and upload of CSV, unknown text upload, Parquet named `.csv`, settings endpoint (roles, validation, non-CSV, re-read, kept across rescans, audit), query over CSV, cross-format join, cache invalidated by file change and by settings change, sandbox refuses other CSV files, settings saved during an introspection (succeeding or failing), stale dialect → 409 and rescan, column security hides detected columns, empty file → error (hive-style folders and header-only files are covered in the catalog tests)

## 4. Web

- [x] 4.1 Upload accepts `.csv,.tsv`; wording "DuckDB, Parquet or CSV" on Sources, New, Home, browser command
- [x] 4.2 Sources preview shows format and CSV dialect summary
- [x] 4.3 Source document "CSV settings" section: detected values, admin form with Detect defaults, save and re-read, error inline; read-only for others
- [x] 4.4 Web tests for preview and settings form (admin and viewer)

## 5. Docs and e2e

- [x] 5.1 README mentions CSV sources and recommends Parquet for large files
- [ ] 5.2 e2e: upload a CSV, see detected dialect, change a setting, re-read, build a model; screenshots light and dark
