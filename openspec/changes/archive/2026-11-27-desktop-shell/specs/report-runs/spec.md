# Spec Delta

## MODIFIED Requirements

### Requirement: Run details
A run SHALL open as a run document showing:
- its trigger, status, answers, revision, model version and timings;
- each block drawn as the viewer draws it, or its error, or that it was skipped or not kept;
- each query's SQL, parameters and duration, in the run's SQL pane;
- the log, in the run's Log pane.

While queued or running, the document SHALL show each block's progress and update until the run finishes. Cancel run SHALL be available only then. Snapshots SHALL use the definition and labels as run, even after edits. Each run SHALL keep at most `QUACKUI_RUN_MAX_BYTES` of results; past that, rows SHALL be dropped and logged.

#### Scenario: Snapshot after an edit
- **WHEN** a report is run and its table then has a column removed
- **THEN** the earlier run's document still shows the table with that column and the values it had

#### Scenario: Over the snapshot budget
- **WHEN** a run's results exceed `QUACKUI_RUN_MAX_BYTES`
- **THEN** the later blocks' rows are not kept, their row counts and SQL are, and the log says so

#### Scenario: Live progress
- **WHEN** a run's document is open while it runs
- **THEN** it shows which blocks are done, running or waiting, and switches to the results when the run finishes

### Requirement: Runs from the report viewer
The report document SHALL offer:
- **Run now**, which runs with the prompt answers on screen and opens the new run as a tab;
- **History**, a tab of the report's bottom pane listing the report's runs;
- **Schedules**, a tab of the same pane listing the report's schedules. Editors and admins can add, edit and delete them there; editing one opens a dialog showing the next three run times.

#### Scenario: Run now
- **WHEN** a viewer answers Year 2024 and chooses Run now
- **THEN** a run with Year = 2024 is started and its tab opens next to the report and updates until it finishes

#### Scenario: Viewer sees schedules
- **WHEN** a viewer opens the Schedules tab
- **THEN** the schedules are listed without Add, edit or delete actions

### Requirement: Run history
Every signed-in user SHALL see runs in File › Runs, newest first, filterable by report and status, in pages, with a preview of the selected run. The list SHALL show:
- the report;
- the trigger;
- the status;
- the start time and duration.

The preview SHALL show the prompt answers, each block's outcome and any failure reason. The list SHALL refresh while any shown run is queued or running.

#### Scenario: Filter by report
- **WHEN** a user opens File › Runs and filters by "Sales overview"
- **THEN** only that report's runs are listed, newest first

#### Scenario: Failure in the preview
- **WHEN** a user selects a partly failed run
- **THEN** the preview names the failed block and its reason, with Open run and Run again
