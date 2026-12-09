# Spec Delta

## ADDED Requirements

### Requirement: Usage commands
`window.quack` SHALL offer `usage.reports` and `usage.models`, taking an optional window of 7, 30, 90 or 365 days and returning the same rows, window start and recording start as File › Usage. They and `workspace.openFile` for the Usage page SHALL be available only to admins and SHALL report a permission error to anyone else.

#### Scenario: Admin lists unused reports
- **WHEN** an admin's agent invokes `usage.reports` with a 90-day window
- **THEN** it receives each report's views, runs, last-used times and whether it is unused

#### Scenario: Editor tries
- **WHEN** an editor's agent invokes `usage.models` or opens the Usage page with `workspace.openFile`
- **THEN** the call reports a permission error
