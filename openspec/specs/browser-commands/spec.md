# browser-commands Specification

## Purpose

TBD - created by archiving change add-relative-date-filters. Update Purpose after archive.

## Requirements

### Requirement: Period commands
Filter, prompt, run and schedule commands SHALL accept periods, and report commands SHALL read and set the report time zone. Command help SHALL describe the period forms, and inspection SHALL include resolved dates.

#### Scenario: Add a period filter
- **WHEN** an agent adds a "last 7 days" filter and inspects the block result
- **THEN** it sees the resolved start and end dates and zone

### Requirement: Calculation commands
Browser commands SHALL list, validate, create, edit and delete model and report calculations with the interface's permissions, draft, undo and error behaviour. Command help SHALL describe the formula language and give examples of each role.

#### Scenario: Validate before creating
- **WHEN** an agent validates a formula with an unknown reference
- **THEN** it receives the problem and position, and the draft is unchanged
