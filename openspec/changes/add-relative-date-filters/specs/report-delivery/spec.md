# Spec Delta

## ADDED Requirements

### Requirement: Period dates in deliveries
A message allowed to carry result data SHALL state the run's resolved period dates and time zone. A link-only message SHALL NOT state periods or dates. A period moving between runs SHALL NOT by itself reset an on-change alert's last known outcome.

#### Scenario: Monthly delivery
- **WHEN** a scheduled "previous month" report is delivered to a recipient allowed to receive data
- **THEN** the message states that month's dates and zone, and the files hold that period

#### Scenario: Link only
- **WHEN** a recipient gets a link-only message for the same run
- **THEN** it names no period or date range
