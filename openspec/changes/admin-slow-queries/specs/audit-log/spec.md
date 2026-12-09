# Spec Delta

## ADDED Requirements

### Requirement: Recorded query cancellations
The system SHALL record each query an admin cancels, naming the admin, the query, its model, its report if any, its origin and how long it had been waiting or running. The entry SHALL be committed together with the cancel request. A refused cancel (unknown or already ended query) and a repeated cancel of the same query SHALL NOT be recorded.

#### Scenario: Admin cancels a query
- **WHEN** an admin cancels a query of Sales overview
- **THEN** an entry names the admin, the query, its model, Sales overview and how long it had run

#### Scenario: Query without a report
- **WHEN** an admin cancels an API token's query that names no report
- **THEN** the entry names the model and no report

#### Scenario: Waiting query
- **WHEN** an admin cancels a query still waiting for a slot
- **THEN** the entry says how long it had waited

#### Scenario: Refused or repeated cancel
- **WHEN** an admin's cancel is answered 404 or 409 `query_finished`, or repeats a cancel already requested
- **THEN** no new entry is recorded
