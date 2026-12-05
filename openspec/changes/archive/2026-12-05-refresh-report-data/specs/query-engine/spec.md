# Spec Delta

## ADDED Requirements

### Requirement: Fresh query batches

A signed-in caller SHALL be able to submit an ordered batch of query specs with an expected model version. The engine SHALL use one matching model version, bypass the result cache, and apply the existing read-only query limits. A completed batch SHALL return ordered query outcomes and one completion time. A batch-wide failure SHALL return an error without outcomes or a completion time.

#### Scenario: Cached results exist

- **WHEN** a viewer submits a batch for a current model version and cached results exist for its specs
- **THEN** the engine executes fresh queries and returns results in request order with one batch completion time

#### Scenario: Model version no longer matches

- **WHEN** the expected model version differs from the current model version at batch start
- **THEN** the engine returns 409 `model_version_mismatch` with the current version and supplies no batch outcomes

#### Scenario: A block query fails

- **WHEN** one or more individual specs fail with `invalid_query` or `query_too_large`
- **THEN** the batch completes with fresh results for successful specs and a structured error for each failed spec in that spec's position in the response

#### Scenario: Execution is unavailable

- **WHEN** the engine runs out of worker slots and cannot enqueue a query
- **THEN** the engine returns 503 `busy` with `Retry-After` and supplies no batch outcomes

### Requirement: Query batch limits and cancellation

The engine SHALL enforce a batch request byte limit before JSON parsing, a separate aggregate response byte limit, and a whole-batch deadline that includes queueing and source checks. Cancellation from the public HTTP route SHALL reach the batch executor. The public route and API SHALL allow the batch to run until its deadline and return its terminal response.

#### Scenario: Request body is too large

- **WHEN** the batch body exceeds 8 MiB, including for a streamed request with no declared length
- **THEN** the API stops reading the body and returns 413 `too_large` before parsing JSON

#### Scenario: The batch exceeds its result budget

- **WHEN** the combined results exceed the batch's byte limit
- **THEN** the engine returns 422 `batch_result_too_large` with the budget and the largest staged query results by index and supplies no batch outcomes

#### Scenario: Whole-batch deadline expires between individual query timeouts

- **WHEN** the batch reaches its deadline even though the current query has time left on its individual timeout
- **THEN** the engine cancels remaining work and the public route returns 504 `query_timeout` without batch outcomes

#### Scenario: Browser disconnects during refresh

- **WHEN** the caller cancels a batch through the public route while a query waits or runs
- **THEN** the queued or running work is cancelled and no remaining queries are started

### Requirement: Source stability during query batches

The engine SHALL check the connected sources and their DuckDB write-ahead logs across the full batch. It SHALL reject the batch with retryable 409 `source_changed` if it detects a source change during execution.

#### Scenario: Source data is updated before refresh

- **WHEN** a DuckDB file gets new rows before the batch starts and its schema remains compatible
- **THEN** all queries run against the updated data without requiring a catalog rescan

#### Scenario: File is replaced between queries

- **WHEN** a source file is replaced while a fresh batch is executing
- **THEN** the engine rejects the batch and returns no results or completion time

#### Scenario: Write-ahead log changes independently

- **WHEN** a source's DuckDB write-ahead log appears, changes, or disappears between queries while the main file's metadata remains stable
- **THEN** the engine rejects the batch with `source_changed`
