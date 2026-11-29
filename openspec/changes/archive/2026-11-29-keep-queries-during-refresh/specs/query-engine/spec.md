# Spec Delta

## ADDED Requirements

### Requirement: Queries during a source refresh
A query SHALL NOT be refused because the statistics of a `ready` source are being refreshed. Until the refresh finishes the query SHALL be checked against the source's last catalog and run on the current file.

#### Scenario: Query while statistics are refreshed
- **WHEN** a scan is refreshing a source whose data changed and whose structure did not, and a report on it runs
- **THEN** the query is answered with the file's current data, not a result cached before the change

#### Scenario: Query after a structure change is found
- **WHEN** a scan has found that a source's structure changed and has not introspected it yet
- **THEN** a query on it is refused with 409 `source_not_ready`

#### Scenario: Refresh finds a broken key
- **WHEN** a refresh finds that a join key verified unique by statistics now has a duplicate
- **THEN** queries after the refresh are refused with 409 `model_needs_review`
