# data-sources Specification

## Purpose
Makes DuckDB and Parquet files available to QuackUI as Sources: found on the data folder or uploaded, introspected read-only, fingerprinted, and browsable, so models can be built on them.

## Requirements

### Requirement: Discovery of data-folder files
The system SHALL discover DuckDB database files and Parquet files anywhere under `/data`, recursively and including `/data/samples`, and register each as a source without user action. Discovery SHALL run at startup (whether or not samples are enabled), again when sample generation finishes, every 10 minutes, and when an admin requests a rescan.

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

### Requirement: Discovery filters
A file SHALL count as a DuckDB database only if it has a `.duckdb`, `.ddb` or `.db` extension and a valid DuckDB file header, and as a Parquet file only if it has a `.parquet` extension and Parquet's marker at both its start and end. Extensions SHALL match regardless of case. Discovery SHALL skip hidden files and directories, temporary sample files, and any symbolic link that resolves outside `/data`.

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

### Requirement: Missing and changed files
A source SHALL become `ready` only after a successful introspection.
- **Missing:** a registered source whose file is no longer present, whether it is a data-folder file or an upload, SHALL be marked `missing` and kept with its last catalog.
- **Re-introspected:** a source SHALL be introspected again when its file reappears, when its size or modification time changes, and on every scan while it is in `error`.

#### Scenario: File removed
- **WHEN** a discovered file is deleted from `./data` and a rescan runs
- **THEN** its source shows status `missing` and still shows its last known tables

#### Scenario: Error retried
- **WHEN** a file could not be opened because another process held it for writing, and the lock is later released without the file changing
- **THEN** the next scan introspects it and it becomes `ready`

#### Scenario: Uploaded file removed
- **WHEN** an uploaded source's file is removed from the uploads volume and a rescan runs
- **THEN** the source shows status `missing`

#### Scenario: File modified
- **WHEN** a table is added to a discovered file and a rescan runs
- **THEN** the source's catalog includes the new table

### Requirement: Upload
Admins SHALL be able to upload a DuckDB or Parquet file. It is stored under `/uploads` and registered as an uploaded source named after the original file name. Uploads larger than the configured maximum (default 2 GB) SHALL be rejected with 413, and uploads within it SHALL succeed through the public web origin. A file that cannot be opened as a DuckDB database or a Parquet file SHALL be rejected with 400 and not kept. A partial or failed upload SHALL leave no file behind. Editors and viewers SHALL NOT be able to upload.

#### Scenario: Upload a database
- **WHEN** an admin uploads `sales_2024.duckdb`
- **THEN** a source named `sales_2024.duckdb` with location `uploads` appears and its tables can be browsed

#### Scenario: Upload a Parquet file
- **WHEN** an admin uploads `orders.parquet`
- **THEN** a source named `orders.parquet` with location `uploads` appears and its one table can be browsed

#### Scenario: Large upload through the web origin
- **WHEN** an admin uploads a 200 MB DuckDB file through the public web port with the default limit
- **THEN** the upload succeeds

#### Scenario: Not a DuckDB file
- **WHEN** an admin uploads a CSV renamed to `data.duckdb`
- **THEN** the upload is rejected with an explanation and no file remains in `/uploads`

#### Scenario: Not a Parquet file
- **WHEN** an admin uploads a CSV renamed to `data.parquet`, or a Parquet file whose footer or first rows cannot be read
- **THEN** the upload is rejected with an explanation and no file remains in `/uploads`

#### Scenario: Editor cannot upload
- **WHEN** an editor attempts an upload
- **THEN** the request is rejected with 403

### Requirement: Deleting uploaded sources
Admins SHALL be able to delete an uploaded source, which removes its file. Deletion SHALL be refused with 409, naming the model, while any version of any model references the source. Data-folder sources SHALL NOT be deletable through QuackUI; they disappear only when their file is removed from `/data`.

#### Scenario: Delete unused upload
- **WHEN** an admin deletes an uploaded source no model uses
- **THEN** the source and its file are removed

#### Scenario: Delete upload in use
- **WHEN** an admin deletes an uploaded source that any version of a model uses
- **THEN** the request is rejected with 409 naming the model, and nothing is removed

### Requirement: Read-only introspection
The system SHALL open source files read-only, with extension loading and external file access disabled except for reading the source's own file, and SHALL never modify them. A file that cannot be opened (corrupt, locked by a writer, unsupported version) SHALL put that source in status `error` with the reason, without affecting other sources.

#### Scenario: File unchanged on disk
- **WHEN** a source is introspected
- **THEN** the file's bytes and modification time are unchanged afterwards

#### Scenario: Symlink swapped after discovery
- **WHEN** a discovered DuckDB or Parquet file is replaced by a symbolic link to a file outside `/data` before it is introspected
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

### Requirement: Catalog contents
For each source the system SHALL record a catalog of:
- schemas and tables, with comments and row counts;
- columns, with name, type, nullability and comment;
- primary keys, unique constraints and foreign keys;
- per-column statistics estimated from a sample of at most 100,000 rows per table: approximate distinct count, null fraction, and minimum and maximum for numeric and date columns.

#### Scenario: Catalog of the retail sample
- **WHEN** a user opens the retail source
- **THEN** they see its tables with row counts, every column's type and comment, and the foreign keys from `sales` to its dimensions

### Requirement: Schema fingerprint
Each catalog SHALL carry a schema fingerprint derived only from the structure: schemas, tables, columns, types, keys and constraints. Changes to row data or statistics SHALL NOT change it. Any structural change SHALL change it.

#### Scenario: Data-only change
- **WHEN** rows are inserted into an existing table of a source and it is re-introspected
- **THEN** its schema fingerprint is unchanged

#### Scenario: Structural change
- **WHEN** a column is dropped from a source table and it is re-introspected
- **THEN** its schema fingerprint changes

### Requirement: Source access by role
Admins SHALL be able to list and browse all sources. Other users SHALL list and browse only sources attached to the current version of a model they have use of; other source ids SHALL answer 404. Only admins SHALL be able to rescan, upload or delete. Sources SHALL be referenced in the API only by id, never by a client-supplied path.

#### Scenario: Viewer browses catalog
- **WHEN** a viewer with use of a model on the retail source opens the Sources page
- **THEN** they see that source and can browse tables and columns, but no Rescan, Upload or Delete actions

#### Scenario: Unrelated source
- **WHEN** a viewer requests a source used by no model they can use
- **THEN** the API answers 404

#### Scenario: Path not accepted
- **WHEN** a client calls a source endpoint with a file path instead of a source id
- **THEN** the request is rejected and no file outside the source registry is read

### Requirement: Sources screens
File › Sources SHALL list every source with name, location (`data` or `uploads`), relative path, size, table count, status and last scan time, with a preview of the selected source (its tables and the main actions). Opening a source SHALL open a source document listing its tables (with row counts and comments) and, per table, its columns (type, nullability, comment, primary key, unique and foreign key markers, approximate distinct count), plus its relationships. A rescan or upload SHALL update the list without reloading the page. Rescan, Upload and New model from this source SHALL be shown to admins only.

#### Scenario: Browse a table
- **WHEN** a user opens the retail source and selects the `sales` table
- **THEN** they see each column's type, comment and key markers, and which dimension each foreign key points to

#### Scenario: Error shown
- **WHEN** a source is in status `error`
- **THEN** the list, preview and document show the reason

#### Scenario: Viewer actions
- **WHEN** a viewer opens File › Sources
- **THEN** they can browse sources but see no Rescan, Upload or New model actions

### Requirement: Statistics under row security
Source catalogs hold statistics computed over all rows. For every non-admin, the source API and screens SHALL omit row counts and sampled column statistics of each table that any row-secured model uses, whether or not the user can use that model. Tables, columns, keys and comments SHALL still be shown for sources the user can browse. No other response to a non-admin SHALL carry the omitted statistics.

#### Scenario: Hidden secured model
- **WHEN** a viewer who can use only an unsecured model browses a table that a secured model they cannot use also reads
- **THEN** its columns are shown without row counts or distinct counts, in API responses as well as on screen, and the page loads normally

#### Scenario: Unsecured table
- **WHEN** the same viewer browses a table that no secured model uses
- **THEN** its statistics are shown

#### Scenario: Admin
- **WHEN** an admin browses the same source
- **THEN** all statistics are shown

### Requirement: Catalogs under column security
For a non-admin, the source API and screens SHALL omit columns hidden from them, with the keys that name them at either end, and SHALL omit statistics and dependencies of every protected column they do not have in full. While a protection of the source names a column its catalog lacks, all the source's statistics and row counts SHALL be withheld from non-admins. No other response to a non-admin SHALL carry the omitted statistics.

#### Scenario: Hidden column
- **WHEN** a viewer without a grant browses the table of a protected column
- **THEN** the column is absent, and the table's other columns are shown

#### Scenario: Masked column
- **WHEN** a viewer with masked access browses it
- **THEN** its name and type are shown without distinct count, minimum or maximum

#### Scenario: Renamed column
- **WHEN** a protected column was renamed in the file and the admin hasn't acted yet
- **THEN** no statistics of the source are shown to viewers

### Requirement: Refresh of changed ready sources
When the file of a `ready` source changes and its catalog evidence is current, a scan SHALL compare the file's structure with the source's schema fingerprint before it collects any statistics. With the same structure the source SHALL stay `ready`, with its last catalog, until the new catalog and statistics replace it. With a different structure, or when it can't be compared, it SHALL be `pending` until introspected. A failed introspection SHALL leave it in `error`.

#### Scenario: Data refreshed with the same structure
- **WHEN** rows are added to the file of a ready source and a scan runs
- **THEN** the source is `ready` throughout the scan, and afterwards its statistics describe the new data

#### Scenario: Structure changed
- **WHEN** a table is added to the file of a ready source and a scan runs
- **THEN** the source is `pending` until it has been introspected, then `ready` with a new schema fingerprint

#### Scenario: Changed file can't be opened
- **WHEN** the file of a ready source is replaced by one that still looks like a data file but can't be opened, and a scan runs
- **THEN** the source is in `error`, and the next scan introspects it again

#### Scenario: Changed file is no longer a data file
- **WHEN** the file of a ready source is replaced by one discovery does not accept, and a scan runs
- **THEN** the source is `missing`

#### Scenario: Refresh fails after the structure check
- **WHEN** the structure is the same but collecting the statistics fails or times out
- **THEN** the source is in `error` with its last catalog kept, the scan goes on with other sources, and the next scan introspects it again

### Requirement: Refresh order and recovery
A scan SHALL check the structure of every `ready` source to refresh before it introspects any source, and SHALL introspect `pending` sources before it refreshes `ready` ones. A refresh that did not finish SHALL be done by the next scan even when the file has not changed again.

#### Scenario: Slow refresh does not hide a schema change
- **WHEN** one scan finds a large source with new rows and another source with a new table
- **THEN** the second source is `pending` before the first one's statistics are collected

#### Scenario: Refresh interrupted
- **WHEN** the API stops after a changed source was noticed and before its refresh finished
- **THEN** the next scan checks its structure again and refreshes the source

### Requirement: Sources folder tree
File › Sources SHALL show its sources as a folder tree built from each data source's relative path: one collapsible row per directory, nested under its parent, with its file count and total size across nested folders. Top-level data files SHALL stay at the top level and uploads SHALL sit in a top-level `uploads/` folder. Folders SHALL start expanded and each user's collapsed folders SHALL be remembered in their browser. Selecting a folder SHALL preview its path, file count and size.

#### Scenario: Folders from directories
- **WHEN** the data folder holds `silver/dnb/country=BE/be_geocodes_dnb.parquet` and `silver/dnb/country=BE/be_prepared_dnb.parquet`
- **THEN** Sources shows `silver/`, `dnb/` and `country=BE/` as nested folder rows, each with 2 files and their combined size, and both files under `country=BE/`

#### Scenario: Top-level files
- **WHEN** a file sits directly in the data folder
- **THEN** it is listed at the top level, after the folders and before `uploads/`

#### Scenario: Uploads folder
- **WHEN** an admin has uploaded a file
- **THEN** it appears under a top-level `uploads/` folder, separate from any data directory named `uploads`

#### Scenario: Collapsed folders remembered
- **WHEN** a user collapses `silver/` and reloads Sources
- **THEN** `silver/` is still collapsed and its files are hidden, while another user in the same browser sees it expanded

#### Scenario: Keyboard
- **WHEN** a folder row is focused
- **THEN** Left collapses it, Right expands it and Enter toggles it, and Left on a file moves to its folder

#### Scenario: Folder preview
- **WHEN** a user selects `silver/dnb/`
- **THEN** the preview shows `data/silver/dnb/`, its file count and total size

#### Scenario: Collapsing hides the selection
- **WHEN** the selected file's folder is collapsed
- **THEN** that folder becomes the selection

#### Scenario: Selecting a hidden file
- **WHEN** a file inside a collapsed folder is selected by link, upload or browser command
- **THEN** its folders expand and the file is selected

#### Scenario: Filter shows parents
- **WHEN** a user filters by `geocodes` while `silver/` is collapsed
- **THEN** the list shows `silver/`, `dnb/`, `country=BE/` and `be_geocodes_dnb.parquet`, and no other files, with counts covering the match only
- **AND** clearing the filter shows `silver/` collapsed again

#### Scenario: Moving a file on disk
- **WHEN** a file is moved to another directory in the data folder and the folder is rescanned
- **THEN** a new source appears under its new directory, and the old source stays as `missing` under its old directory

### Requirement: Source pickers grouped by folder
The source pickers for a model (New › Model and the model editor's attach and replace menus) SHALL group sources by the data folder's directories, in the same order as File › Sources, with uploads under `uploads/`.

#### Scenario: New model picker
- **WHEN** an admin opens New › Model and the data folder holds `silver/dnb/be.parquet` and `top.duckdb`
- **THEN** `be.parquet` is listed under the nested `silver/` and `dnb/` folder headings, and `top.duckdb` at the top level

#### Scenario: Same file name in two folders
- **WHEN** `country=BE/companies.parquet` and `country=LU/companies.parquet` are both ready
- **THEN** each picker shows them under different folders, so they can be told apart

#### Scenario: Attach menu
- **WHEN** an admin opens **Attach another source…** in the model editor
- **THEN** the unattached ready sources are grouped under their folder paths, such as `data/silver/dnb/` and `uploads/`

### Requirement: Parquet source catalog
A Parquet source SHALL have exactly one table, in schema `main`, named after its file by the Parquet table name rules. Its columns SHALL be those stored in the file, all nullable, with row count and statistics as for any table, and no declared keys or comments. Folder names SHALL NOT add columns.

#### Scenario: Single table
- **WHEN** a user opens the source `Sales 2024.parquet`
- **THEN** it has one table, `main.sales_2024`, with the file's columns, types and row count

#### Scenario: Hive-style folder
- **WHEN** a Parquet file without a `year` column is at `./data/year=2024/part.parquet`
- **THEN** its table has no `year` column

#### Scenario: Join key found
- **WHEN** a model is drafted from a Parquet file whose `customer_id` is unique and another source with a `customer_id` column of the same type
- **THEN** the same join inference applies as for DuckDB tables without declared keys

#### Scenario: Unsupported columns
- **WHEN** a Parquet file has nested columns
- **THEN** they are listed as unsupported and its other columns can be modelled

#### Scenario: Data-only change
- **WHEN** a Parquet file is replaced by one with the same columns and different rows and is re-introspected
- **THEN** its schema fingerprint is unchanged

#### Scenario: Structural change
- **WHEN** a Parquet file is replaced by one with a column removed and is re-introspected
- **THEN** its schema fingerprint changes

### Requirement: Upload format and name
The format of an uploaded file SHALL be decided by its contents. When the original name has none of that format's extensions, the format's extension SHALL be appended to it.

#### Scenario: Name disagrees with contents
- **WHEN** an admin uploads a Parquet file named `data.duckdb`
- **THEN** the source is named `data.duckdb.parquet` and works as a Parquet source

### Requirement: Parquet table name
A Parquet source's table SHALL be named from its registered file name without `.parquet`, lowercased, with each run of characters other than `a-z`, `0-9` and `_` replaced by one underscore and leading and trailing underscores removed. An empty name SHALL become `source`, a name not starting with a letter SHALL be prefixed `s_`, and names SHALL be cut to 63 characters.

#### Scenario: Numeric name
- **WHEN** the file is `2024.parquet`
- **THEN** its table is `s_2024`

#### Scenario: No usable characters
- **WHEN** the file is `売上.parquet`
- **THEN** its table is `source`

#### Scenario: Symbolic link
- **WHEN** `latest.parquet` is a symbolic link to `orders_42.parquet` inside the data folder
- **THEN** the table of the source `latest.parquet` is `latest`
