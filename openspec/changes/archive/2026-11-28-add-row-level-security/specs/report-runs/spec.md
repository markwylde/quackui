# Spec Delta

## MODIFIED Requirements

### Requirement: Run history
Each user SHALL see the runs of reports they can view in File › Runs, newest first, filterable by report and status, in pages, with a preview of the selected run. The list SHALL show:
- the report;
- the trigger;
- the status;
- the start time and duration.

The preview SHALL show the prompt answers and, to users with access to the run's data, each block's outcome and any failure reason; others see only a failure code and a notice. The list SHALL refresh while any shown run is queued or running.

#### Scenario: Filter by report
- **WHEN** a user opens File › Runs and filters by "Sales overview", which they can view
- **THEN** only that report's runs are listed, newest first

#### Scenario: Failure in the preview
- **WHEN** a user with access to its data selects a partly failed run
- **THEN** the preview names the failed block and its reason, with Open run and Run again

#### Scenario: Failure without data access
- **WHEN** a user without access to its data selects that run
- **THEN** the list and preview carry no error text or block outcomes, in API responses as well as on screen
