# Spec Delta

## MODIFIED Requirements

### Requirement: Sandboxed read-only execution
Queries SHALL run off the API's main thread in a private in-memory DuckDB exposing each source read-only under its alias after introspection's containment checks (DuckDB files and Postgres databases attached `READ_ONLY`, Parquet and CSV files as views), with extension autoloading, spilling to disk and external access disabled, except reading the Parquet and CSV files and the Postgres databases of the model's own sources. Only a single `SELECT` statement SHALL run. Each query SHALL have a timeout and memory limit. A bounded number SHALL run at once and a bounded number wait; beyond that the API SHALL answer 503 `busy`.

#### Scenario: Timeout
- **WHEN** a query runs longer than `QUACKUI_QUERY_TIMEOUT_S`
- **THEN** it is stopped, the API answers 504 `query_timeout`, its slot is released and later queries still run

#### Scenario: Queue full
- **WHEN** more queries arrive than can run or wait
- **THEN** the extra ones get 503 `busy` at once

#### Scenario: Client disconnects
- **WHEN** a caller aborts while its query waits or runs
- **THEN** the query is removed from the queue or stopped

#### Scenario: Files untouched
- **WHEN** queries run against a source
- **THEN** its file's bytes and modification time are unchanged

#### Scenario: Statement that is not a SELECT
- **WHEN** the query sandbox is given a `COPY`, `ATTACH` or other statement that is not a `SELECT`, including one that writes directly to a Parquet or CSV source's own file
- **THEN** it is refused before running and the file is unchanged

#### Scenario: Other Postgres databases stay unreachable
- **WHEN** SQL in the query sandbox of a model with a Postgres source tries to attach another database or a different Postgres server
- **THEN** it is refused

### Requirement: Result cache
Results SHALL be cached in Postgres under a key hashing the engine version, model id and version, normalised spec, effective limit, the caller's effective row filter and column access, and each source's id, fingerprint and current file size and modification time, and those of its write-ahead log (WAL) or its absence, read at query time; for a Postgres source, its connection version instead of file state. A cached result over a Postgres source SHALL be served only until its TTL expires, since changes in the database can't be detected. A result SHALL not be stored if a file or its WAL changed while it ran. Entries SHALL expire after a TTL (0 disables the cache) and be purged periodically, also when the cache exceeds its total size cap. Callers MAY bypass the cache.

#### Scenario: Repeat query served from cache
- **WHEN** the same query runs twice in a row
- **THEN** the second response says it is cached and returns the same rows

#### Scenario: Data change invalidates
- **WHEN** a source file's data changes (same structure), even before a rescan
- **THEN** the next query runs again and reflects the new data

#### Scenario: Change only in the WAL invalidates
- **WHEN** a change to a source is committed to its WAL and the main file's size and modification time stay the same
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL of a symlinked source
- **WHEN** a source is a symlink to a DuckDB file and a change is committed only to the WAL beside the target file
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL removed between queries
- **WHEN** a result was cached while a source had a WAL, and a checkpoint then removes the WAL
- **THEN** the next query runs again

#### Scenario: Checkpoint while the state is read
- **WHEN** a checkpoint moves a committed change from the WAL into the main file while a query reads their state
- **THEN** a result cached before that change is not served

#### Scenario: Unreadable WAL
- **WHEN** a result was cached while a source had no WAL, and the source's WAL state now can't be read
- **THEN** that cached result is not served

#### Scenario: Source path containing a question mark
- **WHEN** a source's real path contains `?` and a change is committed only to its WAL
- **THEN** the next query runs again and reflects the change

#### Scenario: Unchanged WAL keeps the cache
- **WHEN** a source has a WAL and the same query runs twice without a change
- **THEN** the second response says it is cached

#### Scenario: WAL changes while the query runs
- **WHEN** a source's WAL appears, changes or is removed while a query runs
- **THEN** the result is returned but not stored

#### Scenario: Equivalent specs share an entry
- **WHEN** two specs differ only in the order of filters or of values in an `in` filter
- **THEN** they use the same cache entry

#### Scenario: Different row filters
- **WHEN** users with different effective row filters run the same query
- **THEN** neither receives the other's cached result

#### Scenario: Rule changed
- **WHEN** a user's rule changes and they repeat a cached query
- **THEN** the result reflects the new rule

#### Scenario: Different column access
- **WHEN** a user with full access and one with a column masked run the same query
- **THEN** neither receives the other's cached result

#### Scenario: Postgres connection edited
- **WHEN** a result over a Postgres source is cached and an admin then edits the source's connection details
- **THEN** the next query runs again

#### Scenario: Postgres data within the TTL
- **WHEN** rows change in a Postgres table after a result over it was cached and before the TTL expires
- **THEN** the cached result may be served, and a caller bypassing the cache gets the current data

### Requirement: Source stability during query batches

The engine SHALL check the connected file sources and their DuckDB write-ahead logs, and the connection version of Postgres sources, across the full batch. It SHALL reject the batch with retryable 409 `source_changed` if it detects a source change during execution.

#### Scenario: Source data is updated before refresh

- **WHEN** a DuckDB file gets new rows before the batch starts and its schema remains compatible
- **THEN** all queries run against the updated data without requiring a catalog rescan

#### Scenario: File is replaced between queries

- **WHEN** a source file is replaced while a fresh batch is executing
- **THEN** the engine rejects the batch and returns no results or completion time

#### Scenario: Write-ahead log changes independently

- **WHEN** a source's DuckDB write-ahead log appears, changes, or disappears between queries while the main file's metadata remains stable
- **THEN** the engine rejects the batch with `source_changed`

#### Scenario: Postgres rows change during a batch

- **WHEN** rows are inserted into a Postgres source's table while a fresh batch is executing
- **THEN** the batch completes, and each query reflects the data at the time it ran

#### Scenario: Postgres connection edited during a batch

- **WHEN** an admin edits a Postgres source's connection details while a fresh batch on it is executing
- **THEN** the engine rejects the batch with `source_changed`
