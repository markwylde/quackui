# Spec Delta

## MODIFIED Requirements

### Requirement: Discovery of data-folder files
The system SHALL discover DuckDB database files, Parquet files and CSV files anywhere under `/data`, recursively and including `/data/samples`, and register each as a source without user action. Discovery SHALL run at startup (whether or not samples are enabled), again when sample generation finishes, every 10 minutes, and when an admin requests a rescan.

#### Scenario: Samples become sources
- **WHEN** sample generation completes on a fresh install
- **THEN** `retail.duckdb` and `web_analytics.duckdb` appear as sources without any user action

#### Scenario: Samples disabled
- **WHEN** QuackUI starts with `QUACKUI_SAMPLES=false` and a DuckDB file already in `./data`
- **THEN** that file appears as a source without an admin rescan

#### Scenario: Nested file found
- **WHEN** a user copies a DuckDB file to `./data/finance/2025/ledger.duckdb` on the host and an admin rescans
- **THEN** a source for `finance/2025/ledger.duckdb` appears

#### Scenario: Parquet file found
- **WHEN** a user copies a Parquet file to `./data/finance/orders.parquet` on the host and an admin rescans
- **THEN** a source for `finance/orders.parquet` appears and becomes `ready`

#### Scenario: CSV file found
- **WHEN** a user copies a CSV file to `./data/finance/budget.csv` on the host and an admin rescans
- **THEN** a source for `finance/budget.csv` appears and becomes `ready`

### Requirement: Discovery filters
A file SHALL count as a DuckDB database only if it has a `.duckdb`, `.ddb` or `.db` extension and a valid DuckDB file header; as a Parquet file only if it has a `.parquet` extension and Parquet's marker at both its start and end; and as a CSV file only if it has a `.csv` or `.tsv` extension and is neither a DuckDB database nor a Parquet file by its contents. Extensions SHALL match regardless of case. Discovery SHALL skip hidden files and directories, temporary sample files, and any symbolic link that resolves outside `/data`.

#### Scenario: Non-DuckDB file ignored
- **WHEN** `./data/notes.db` is a SQLite database or a text file
- **THEN** no source is registered for it

#### Scenario: Symlink escaping the data folder
- **WHEN** `./data/escape.duckdb` is a symbolic link to a file outside `/data`
- **THEN** no source is registered for it

#### Scenario: Not really Parquet
- **WHEN** `./data/notes.parquet` is a text file, a DuckDB database or a Parquet file with an encrypted footer
- **THEN** no source is registered for it

#### Scenario: Copy in progress
- **WHEN** a scan finds a Parquet file whose end has not been written yet
- **THEN** no source is registered until a later scan finds it complete

#### Scenario: Not really CSV
- **WHEN** `./data/export.csv` is a Parquet file or a DuckDB database
- **THEN** no source is registered for it

#### Scenario: Other text files ignored
- **WHEN** `./data/readme.txt` and `./data/rows.json` are present
- **THEN** no source is registered for them

#### Scenario: Symlink escaping the data folder as CSV
- **WHEN** `./data/escape.csv` is a symbolic link to a file outside `/data`
- **THEN** no source is registered for it

### Requirement: Upload
Admins SHALL be able to upload a DuckDB, Parquet or CSV file. It is stored under `/uploads` and registered as an uploaded source named after the original file name. Uploads larger than the configured maximum (default 2 GB) SHALL be rejected with 413, and uploads within it SHALL succeed through the public web origin. A file that cannot be opened as a DuckDB database, a Parquet file or a CSV file SHALL be rejected with 400 and not kept. A partial or failed upload SHALL leave no file behind. Editors and viewers SHALL NOT be able to upload.

#### Scenario: Upload a database
- **WHEN** an admin uploads `sales_2024.duckdb`
- **THEN** a source named `sales_2024.duckdb` with location `uploads` appears and its tables can be browsed

#### Scenario: Upload a Parquet file
- **WHEN** an admin uploads `orders.parquet`
- **THEN** a source named `orders.parquet` with location `uploads` appears and its one table can be browsed

#### Scenario: Upload a CSV file
- **WHEN** an admin uploads `budget.csv`
- **THEN** a source named `budget.csv` with location `uploads` appears and its one table can be browsed

#### Scenario: Large upload through the web origin
- **WHEN** an admin uploads a 200 MB DuckDB file through the public web port with the default limit
- **THEN** the upload succeeds

#### Scenario: Not a DuckDB file
- **WHEN** an admin uploads a CSV renamed to `data.duckdb`
- **THEN** the upload is rejected with an explanation and no file remains in `/uploads`

#### Scenario: Not a Parquet file
- **WHEN** an admin uploads a CSV renamed to `data.parquet`, or a Parquet file whose footer or first rows cannot be read
- **THEN** the upload is rejected with an explanation and no file remains in `/uploads`

#### Scenario: Unreadable CSV
- **WHEN** an admin uploads `data.csv` whose first rows DuckDB cannot read as CSV with the default settings
- **THEN** the upload is rejected with DuckDB's reason and no file remains in `/uploads`

#### Scenario: Unknown text file
- **WHEN** an admin uploads `notes.txt` that is neither a DuckDB database nor a Parquet file
- **THEN** the upload is rejected with an explanation saying CSV files must end in `.csv` or `.tsv`, and no file remains in `/uploads`

#### Scenario: Editor cannot upload
- **WHEN** an editor attempts an upload
- **THEN** the request is rejected with 403

### Requirement: Read-only introspection
The system SHALL open source files read-only, with extension loading and external file access disabled except for reading the source's own file, and SHALL never modify them. A file that cannot be opened (corrupt, locked by a writer, unsupported version, or rows that do not fit the CSV dialect and column types detected) SHALL put that source in status `error` with the reason, without affecting other sources.

#### Scenario: File unchanged on disk
- **WHEN** a source is introspected
- **THEN** the file's bytes and modification time are unchanged afterwards

#### Scenario: Symlink swapped after discovery
- **WHEN** a discovered DuckDB, Parquet or CSV file is replaced by a symbolic link to a file outside `/data` before it is introspected
- **THEN** the target is not opened and the source shows status `error`

#### Scenario: Corrupt file
- **WHEN** a discovered file has a DuckDB header but corrupt contents
- **THEN** that source shows status `error` with a reason, and other sources are introspected normally

#### Scenario: Corrupt Parquet file
- **WHEN** a discovered Parquet file has valid markers but corrupt or encrypted contents
- **THEN** that source shows status `error` with a reason, and other sources are introspected normally

#### Scenario: Pattern characters in a Parquet path
- **WHEN** a discovered Parquet file's path contains `*`, `?` or `[`
- **THEN** its source shows status `error` asking for it to be renamed, and no other file is read in its place

#### Scenario: Pattern characters in a CSV path
- **WHEN** a discovered CSV file's path contains `*`, `?` or `[`
- **THEN** its source shows status `error` asking for it to be renamed, and no other file is read in its place

#### Scenario: CSV row that does not fit
- **WHEN** a CSV file's column is detected as a number from its first rows and a later row holds text in that column
- **THEN** the source shows status `error` with a reason naming the line, without the row's values or column names, and other sources are introspected normally

### Requirement: Sources screens
File › Sources SHALL list every source with name, location (`data` or `uploads`), relative path, size, table count, status and last scan time, with a preview of the selected source (its format, its tables and the main actions). Opening a source SHALL open a source document listing its tables (with row counts and comments) and, per table, its columns (type, nullability, comment, primary key, unique and foreign key markers, approximate distinct count), plus its relationships. For a CSV source the preview and document SHALL also show the detected dialect, and the document SHALL show its read settings. A rescan or upload SHALL update the list without reloading the page. Rescan, Upload, New model from this source and changing CSV read settings SHALL be offered to admins only.

#### Scenario: Browse a table
- **WHEN** a user opens the retail source and selects the `sales` table
- **THEN** they see each column's type, comment and key markers, and which dimension each foreign key points to

#### Scenario: Error shown
- **WHEN** a source is in status `error`
- **THEN** the list, preview and document show the reason

#### Scenario: Viewer actions
- **WHEN** a viewer opens File › Sources
- **THEN** they can browse sources but see no Rescan, Upload or New model actions

#### Scenario: Detected dialect shown
- **WHEN** a user opens a CSV source that was read with semicolons as delimiters and a header row
- **THEN** the source shows delimiter `;`, header yes, and each column with its detected type

#### Scenario: Viewer cannot change settings
- **WHEN** a viewer opens a CSV source document
- **THEN** they see its settings and detected dialect but cannot change them

### Requirement: Upload format and name
The format of an uploaded file SHALL be decided by its contents when they are a DuckDB database or a Parquet file; otherwise the file SHALL be treated as CSV when its original name ends in `.csv` or `.tsv`, regardless of case. When the original name has none of that format's extensions, the format's extension SHALL be appended to it.

#### Scenario: Name disagrees with contents
- **WHEN** an admin uploads a Parquet file named `data.duckdb`
- **THEN** the source is named `data.duckdb.parquet` and works as a Parquet source

#### Scenario: Parquet named as CSV
- **WHEN** an admin uploads a Parquet file named `data.csv`
- **THEN** the source is named `data.csv.parquet` and works as a Parquet source

#### Scenario: Tab-separated upload
- **WHEN** an admin uploads `Visits.TSV`
- **THEN** the source is named `Visits.TSV` and its table has the file's tab-separated columns

## ADDED Requirements

### Requirement: CSV source catalog
A CSV source SHALL have exactly one table, in schema `main`, named from its registered file name without `.csv` or `.tsv` by the Parquet table name rules. Its columns SHALL be those detected or set by its read settings, all nullable, with row count and statistics as for any table, and no declared keys or comments. The schema fingerprint SHALL cover the columns and their types, so a change of header, delimiter or detected type that changes them changes it.

#### Scenario: Single table
- **WHEN** a user opens the source `Budget 2025.csv`
- **THEN** it has one table, `main.budget_2025`, with the file's columns, detected types and row count

#### Scenario: Types detected
- **WHEN** a CSV file has columns of whole numbers, decimals, ISO dates and text
- **THEN** its columns are an integer type, a floating-point type, `DATE` and `VARCHAR`

#### Scenario: Join key found
- **WHEN** a model is drafted from a CSV file whose `customer_id` is unique and another source with a `customer_id` column of the same kind
- **THEN** the same join inference applies as for DuckDB tables without declared keys

#### Scenario: Data-only change
- **WHEN** rows are appended to a CSV file without changing its columns' types and it is re-introspected
- **THEN** its schema fingerprint is unchanged

#### Scenario: Structural change
- **WHEN** a column is removed from a CSV file and it is re-introspected
- **THEN** its schema fingerprint changes

### Requirement: CSV dialect detection
Introspection of a CSV source SHALL detect its dialect (delimiter, quote, escape, line ending, rows skipped, header, date and timestamp formats) and each column's name and type, honouring every saved read setting, and SHALL record the result with the catalog. Refresh structure checks SHALL detect again with the saved settings. Queries SHALL read the file with exactly the recorded dialect and column types until the next successful introspection. Folder names SHALL NOT add columns.

#### Scenario: Semicolon file
- **WHEN** a CSV file uses `;` between fields and `"` around fields containing `;`
- **THEN** the detected delimiter is `;` and a quoted field containing `;` stays one value

#### Scenario: No header
- **WHEN** a CSV file's first row holds data rather than names
- **THEN** the detected header is no and the columns are named `column0`, `column1`, …

#### Scenario: Header only
- **WHEN** a CSV file holds a header row and no data
- **THEN** the source is `ready` with one table of zero rows

#### Scenario: Empty file
- **WHEN** a CSV file is empty
- **THEN** the source shows status `error` with a reason

#### Scenario: Hive-style folder
- **WHEN** a CSV file without a `region` column is at `./data/region=eu/sales.csv`
- **THEN** its table has no `region` column

#### Scenario: Type change found by refresh
- **WHEN** rows appended to a ready CSV source's file make detection choose a different type for a column, and a scan runs
- **THEN** the source is `pending` until it has been introspected, then `ready` with a new schema fingerprint

#### Scenario: Copy in progress
- **WHEN** a scan reads a CSV file that is still being written
- **THEN** the source reflects the rows written so far, and a later scan refreshes it once the size or modification time has changed

#### Scenario: Recorded dialect no longer fits
- **WHEN** a ready CSV source's file changes so that a row no longer fits the recorded types, and a query runs before the next scan
- **THEN** the query answers 409 `source_not_ready` with a reason naming the line, without the row's values or column names, never columns that differ from the catalog, and a rescan is requested

#### Scenario: Detected columns under column security
- **WHEN** a viewer without a grant opens a CSV source with a protected column
- **THEN** neither its catalog nor its detected dialect names that column

### Requirement: CSV read settings
Admins SHALL be able to set, for a CSV source: delimiter (one character, tab allowed), quote, escape, whether the first row is a header, rows to skip (0 to 1,000), null text (at most 32 characters), decimal separator (`.` or `,`), date and timestamp formats (at most 64 characters each), encoding (`utf-8`, `utf-16` or `latin-1`), and whether to read every column as text. Each setting SHALL default to detection. Single characters SHALL NOT be line breaks, and the delimiter SHALL differ from the quote and escape. Settings SHALL apply only to CSV sources.

#### Scenario: Override decimal separator
- **WHEN** an admin sets the decimal separator of a CSV source with values like `1,5` to `,`
- **THEN** after the re-read that column is a floating-point type and `1,5` reads as 1.5

#### Scenario: Override header
- **WHEN** detection treated a CSV file's first row as data and an admin sets header to yes
- **THEN** after the re-read the columns are named from the first row and the row count is one less

#### Scenario: All text
- **WHEN** an admin sets "read every column as text" on a CSV source whose re-read failed because of a row that did not fit a detected type
- **THEN** after the re-read every column is `VARCHAR` and the source is `ready`

#### Scenario: Invalid settings
- **WHEN** an admin saves a two-character delimiter, a line break as quote, or a delimiter equal to the quote
- **THEN** the request is rejected with 400 and nothing changes

#### Scenario: Not a CSV source
- **WHEN** an admin saves CSV settings for a DuckDB or Parquet source
- **THEN** the request is rejected with 409 and nothing changes

### Requirement: Saving CSV read settings
Saving CSV read settings SHALL record them, be audited, and put the source back to `pending` (unless it is `missing`) so it is introspected again with them; queries on it SHALL answer `source_not_ready` until that introspection finishes. An introspection that started with earlier settings SHALL NOT make the source `ready`, and saving SHALL NOT wait for a running introspection. Settings SHALL survive rescans, file changes and the source going `missing`. Only admins SHALL save settings; other users with access to the source SHALL see them.

#### Scenario: Editor cannot change settings
- **WHEN** an editor saves CSV settings
- **THEN** the request is rejected with 403

#### Scenario: Settings change structure
- **WHEN** a model uses a CSV source and an admin changes a setting that renames its columns
- **THEN** after the re-read the source's fingerprint differs and the model reports the schema change as for any changed source

#### Scenario: Settings kept across rescans
- **WHEN** an admin sets the delimiter of a CSV source to `|` and the file later changes and is rescanned
- **THEN** the re-read still uses `|`

#### Scenario: Saved during an introspection
- **WHEN** an admin saves settings while an introspection with the earlier settings is running
- **THEN** the save answers at once, the earlier introspection's result is discarded, and the source becomes `ready` only after an introspection with the new settings
