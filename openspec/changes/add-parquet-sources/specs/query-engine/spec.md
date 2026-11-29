# Spec Delta

## MODIFIED Requirements

### Requirement: Sandboxed read-only execution
Queries SHALL run off the API's main thread in a private in-memory DuckDB exposing each source read-only under its alias after introspection's containment checks (DuckDB files attached `READ_ONLY`, Parquet files as views), with extension autoloading, spilling to disk and external access disabled, except reading the Parquet files of the model's own sources. Only a single `SELECT` statement SHALL run. Each query SHALL have a timeout and memory limit. A bounded number SHALL run at once and a bounded number wait; beyond that the API SHALL answer 503 `busy`.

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
- **WHEN** the query sandbox is given a `COPY`, `ATTACH` or other statement that is not a `SELECT`, including one that writes directly to a Parquet source's own file
- **THEN** it is refused before running and the file is unchanged

## ADDED Requirements

### Requirement: Parquet source execution
A query over Parquet sources SHALL run under the same limits and sandbox as any other query. Besides the model's DuckDB sources, only the resolved, contained Parquet files of that model's sources SHALL be readable while it runs, and no file SHALL be writable.

#### Scenario: Parquet measure by dimension
- **WHEN** a query sums a column of a Parquet source by another of its columns
- **THEN** the result equals the same aggregation computed over the file directly

#### Scenario: Join across formats
- **WHEN** a model joins a Parquet source to a table of a DuckDB source and a query uses fields of both
- **THEN** it returns correct joined results

#### Scenario: Other files stay unreadable
- **WHEN** SQL in the query sandbox reads a Parquet file in the same folder that is not a source of the model
- **THEN** it is refused

#### Scenario: Symlink swapped before a query
- **WHEN** a Parquet source's file or a parent folder is replaced by a symbolic link leading outside the allowed folders, and a query runs
- **THEN** the query fails and the target is not read

#### Scenario: Files untouched
- **WHEN** queries run against a Parquet source
- **THEN** its bytes and modification time are unchanged

#### Scenario: Changed file not served from cache
- **WHEN** a Parquet file is replaced by one with the same columns, different rows and a different size or modification time, and the same query runs again
- **THEN** the result reflects the new rows

#### Scenario: Row and column security
- **WHEN** a viewer with a row rule or a hidden column on a model over a Parquet source runs a query
- **THEN** rows are filtered and the column is withheld as for a DuckDB source
