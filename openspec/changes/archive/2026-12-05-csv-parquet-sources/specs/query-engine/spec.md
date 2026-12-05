# Spec Delta

## MODIFIED Requirements

### Requirement: Sandboxed read-only execution
Queries SHALL run off the API's main thread in a private in-memory DuckDB exposing each source read-only under its alias after introspection's containment checks (DuckDB files attached `READ_ONLY`, Parquet and CSV files as views), with extension autoloading, spilling to disk and external access disabled, except reading the Parquet and CSV files of the model's own sources. Only a single `SELECT` statement SHALL run. Each query SHALL have a timeout and memory limit. A bounded number SHALL run at once and a bounded number wait; beyond that the API SHALL answer 503 `busy`.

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

## ADDED Requirements

### Requirement: CSV source execution
A query over CSV sources SHALL run under the same limits and sandbox as any other query, reading each CSV file with the dialect and column types recorded at its source's last successful introspection. Besides the model's DuckDB sources, only the resolved, contained Parquet and CSV files of that model's sources SHALL be readable while it runs, and no file SHALL be writable. A cached result SHALL NOT be served once the CSV source has been introspected again since it was computed. A CSV source without a valid recorded dialect SHALL NOT be queried.

#### Scenario: CSV measure by dimension
- **WHEN** a query sums a column of a CSV source by another of its columns
- **THEN** the result equals the same aggregation computed over the file directly with the recorded dialect

#### Scenario: Join across formats
- **WHEN** a model joins a CSV source to a Parquet source and to a table of a DuckDB source and a query uses fields of all three
- **THEN** it returns correct joined results

#### Scenario: Other files stay unreadable
- **WHEN** SQL in the query sandbox reads a CSV file in the same folder that is not a source of the model
- **THEN** it is refused

#### Scenario: Symlink swapped before a query
- **WHEN** a CSV source's file or a parent folder is replaced by a symbolic link leading outside the allowed folders, and a query runs
- **THEN** the query fails and the target is not read

#### Scenario: Changed file not served from cache
- **WHEN** rows are appended to a CSV file, changing its size or modification time, and the same query runs again
- **THEN** the result reflects the new rows

#### Scenario: Changed settings not served from cache
- **WHEN** an admin changes a CSV source's null text, it is re-read with the same columns and the same query runs again
- **THEN** the result reflects the new setting
