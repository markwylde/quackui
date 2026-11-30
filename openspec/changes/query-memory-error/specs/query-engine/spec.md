# Spec Delta

## ADDED Requirements

### Requirement: Memory limit error
A running query stopped because it reached its memory limit SHALL be refused with 422 `query_out_of_memory` and a message naming the limit in MB. In a batch that completes it SHALL fail only its own query. `query_too_large` SHALL only mean a result over the byte cap.

#### Scenario: Small result, large query
- **WHEN** a query whose result is one row needs more than `QUACKUI_QUERY_MEMORY_MB`
- **THEN** the API answers 422 `query_out_of_memory` with a message naming that limit, and later queries still run

#### Scenario: One query of a batch
- **WHEN** one query of a batch reaches the memory limit
- **THEN** its outcome is `query_out_of_memory` and the batch's other queries return their results

#### Scenario: Words in another error
- **WHEN** a running query fails in DuckDB for another reason and the error text quotes "out of memory" or "memory limit"
- **THEN** the API answers 500 `query_failed`

#### Scenario: Result over the byte cap
- **WHEN** a result is larger than the byte cap
- **THEN** the API still answers 422 `query_too_large`
