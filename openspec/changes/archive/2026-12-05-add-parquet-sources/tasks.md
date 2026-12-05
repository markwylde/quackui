# Tasks

## 1. Catalog

- [x] 1.1 Add `detectFormat` and `.parquet` discovery (D3) in `packages/catalog/src/discover.ts`; verify with `discover.test.ts` cases for valid, mismatched, encrypted, truncated, mixed-case and symlinked files
- [x] 1.2 Strip `.parquet` in `defaultAlias` and verify with a shared test covering numeric, non-ASCII, empty and long names
- [x] 1.3 Add `openSources` (D1, D2, D4, D5) and move `introspect` and `probe` onto it, removing `attachReadOnly`; verify with tests for sibling reads, symlink and parent swaps, glob characters, quotes in names, Hive folders and several sources at once
- [x] 1.4 Read the structure of Parquet views in introspection (D6); verify with tests for columns, types, nested columns, empty files, row counts, uniqueness, fingerprints, corrupt files and unchanged bytes
- [x] 1.5 Update the data-sources Purpose and README; verify wording covers Parquet

## 2. API

- [x] 2.1 Use `detectFormat` in upload and reconcile, and finalise upload names by format (D7); verify with `sources.test.ts` for upload, rejection, naming, discovery, missing and changed files
- [x] 2.2 Use `openSources` in the query worker and refuse statements that are not a `SELECT`; verify with tests for a Parquet model, a cross-format join, `COPY ... (USE_TMP_FILE false)` to the source itself, a swap to a symlink, unchanged bytes, and a changed file not served from cache
- [x] 2.3 Verify with tests over Parquet that row filters, hidden columns, withheld statistics, a report run with CSV export, and `needs_review` after a structural change behave as for DuckDB

## 3. Web

- [x] 3.1 Accept `.parquet` in Sources and update wording in Sources, New, Home and browser commands, and say "1 table"; verify with web tests
- [x] 3.2 Add e2e coverage for uploading a Parquet file, browsing it and drafting a model, with screenshots; verify with `scripts/e2e.sh`

## 4. Integration

- [x] 4.1 Verify typecheck, lint and the whole test suite pass
