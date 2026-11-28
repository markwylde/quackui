# Spec Delta

## ADDED Requirements

### Requirement: Run period dates
A run SHALL fix one instant and one time zone when it starts executing, and resolve every period in all its queries from them. Scheduled runs SHALL use the schedule's zone; manual runs the report's. The run SHALL record the zone and each resolved period, and its document SHALL show them. Opening a past run SHALL show the recorded dates without resolving again.

#### Scenario: Schedule zone
- **WHEN** a report in UTC with a today filter is run by an `America/New_York` schedule at 21:00 New York time
- **THEN** the run uses that New York date and records it with the zone

#### Scenario: Run crosses midnight
- **WHEN** a run starts at 23:59 and its later queries execute after midnight
- **THEN** all its queries use the same dates

### Requirement: Schedule period answers
A schedule's prompt answers MAY be relative periods, which SHALL be resolved afresh by each run. The schedule dialog SHALL state that its time zone also decides period dates.

#### Scenario: Monthly report
- **WHEN** a monthly schedule answers "previous month"
- **THEN** each run covers the month before that run
