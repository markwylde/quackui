# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
