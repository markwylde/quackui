# Spec Delta

## ADDED Requirements

### Requirement: Period dates in exports
A live export SHALL resolve all its periods from one instant in the report's time zone. XLSX and PDF SHALL state each period with its zone and dates; CSV SHALL hold data only. If the dates differ from those on the requester's screen, the requester SHALL be told. Run exports SHALL use the run's recorded dates, and Print the dates on screen, without resolving again.

#### Scenario: Export after midnight
- **WHEN** a view showing yesterday's `today` is exported after midnight
- **THEN** the file uses and states the new date, and the user is told it differs from the screen

#### Scenario: Old run
- **WHEN** a run with a "previous month" filter is exported two months later
- **THEN** the file holds the stored rows and states the recorded dates
