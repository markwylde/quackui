# Spec Delta

## ADDED Requirements

### Requirement: Query monitoring commands
`window.quack` SHALL offer `queries.status`, returning the same status as File › Queries, and `queries.list`, returning the same rows as the page for a list of `active`, `slowest`, `failing`, `reports` or `models`. Except for `active`, which ignores it, `queries.list` SHALL take an optional window of 24 hours, 7 days or 30 days.

#### Scenario: Admin reads status
- **WHEN** an admin's agent invokes `queries.status`
- **THEN** it receives the slots, active counts, runs and cache state

#### Scenario: Admin finds the slowest queries
- **WHEN** an admin's agent invokes `queries.list` with `slowest` and a 24-hour window
- **THEN** it receives the slowest queries of the last 24 hours with their model, report, duration and SQL

#### Scenario: Admin ranks models
- **WHEN** an admin's agent invokes `queries.list` with `models`
- **THEN** it receives the models ranked by query time over 7 days

### Requirement: Cancelling a query by command
`queries.cancel` SHALL take a query id and, after the same confirmation as the page's Cancel button, given as a pending decision, cancel it. A query that already ended SHALL be reported with code `query_finished`.

#### Scenario: Admin cancels
- **WHEN** an admin's agent invokes `queries.cancel` with the id of a running query and the decision is confirmed
- **THEN** the query is cancelled

#### Scenario: Declined
- **WHEN** the decision is declined
- **THEN** nothing is cancelled

#### Scenario: Already ended
- **WHEN** the query ended before the cancel
- **THEN** the call reports `query_finished`

### Requirement: Query monitoring commands are admin only
`queries.status`, `queries.list`, `queries.cancel` and `workspace.openFile` for the Queries page SHALL be available only to admins and SHALL report a permission error to anyone else.

#### Scenario: Editor tries
- **WHEN** an editor's agent invokes `queries.status` or opens the Queries page with `workspace.openFile`
- **THEN** the call reports a permission error
