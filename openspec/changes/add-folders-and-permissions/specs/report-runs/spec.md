# Spec Delta

## ADDED Requirements

### Requirement: Hidden runs
A run of a report the user cannot view SHALL NOT be listed, and its details, results and cancel endpoints SHALL answer 404.

#### Scenario: Pages with hidden runs
- **WHEN** many newer runs belong to reports the user cannot view
- **THEN** pages are still full of viewable runs and paging reaches all of them

## MODIFIED Requirements

### Requirement: Manual runs
A user who can view a report SHALL be able to start a run of it, with prompt answers; others SHALL get 404. The API SHALL queue it and answer 202 with the run. Answers SHALL be checked like viewer answers. A required prompt with neither an answer nor a default SHALL get 400 `prompt_required`, and nothing SHALL be queued. Runs SHALL be executed by a pg-boss queue with bounded concurrency.

#### Scenario: Viewer runs a report
- **WHEN** a viewer starts a run of a report they can view, with no prompts
- **THEN** the API answers 202 with a queued run, and the run later succeeds

#### Scenario: Missing required answer
- **WHEN** a run is started without an answer for a required prompt that has no default
- **THEN** the API answers 400 `prompt_required` naming the prompt, and no run is recorded

### Requirement: Cancelling runs
While a run is queued or running, it SHALL be cancellable by whoever started it, if they can still view the report, and by anyone who can edit the report. A running run SHALL stop its current query and keep the results it already has. Cancelling an already cancelled run SHALL succeed without change. Cancelling another finished run SHALL get 409 `run_finished`.

#### Scenario: Cancel a queued run
- **WHEN** a user who can edit the report cancels a queued run
- **THEN** it becomes `cancelled` and never runs

#### Scenario: Cancel a running run
- **WHEN** a run is cancelled after its first block finished and while its second block's query runs
- **THEN** the run is `cancelled`, the first block keeps its result, and the second query is stopped

### Requirement: Schedules
Users who can edit a report SHALL be able to add, edit, enable, disable and delete its schedules. Each schedule has:
- a name;
- a five-field cron expression and an IANA time zone;
- prompt answers.

Invalid cron or time zones, minutes less than 5 apart, and answers that leave a required prompt unanswered SHALL get 400 `invalid_schedule` with the reason. Users who can only view the report SHALL see schedules but not change them.

#### Scenario: Daily schedule
- **WHEN** a user who can edit the report adds a schedule "Morning" with cron `0 7 * * *` in `Europe/London`
- **THEN** it is saved, enabled, and lists its next three run times at 07:00 London time

#### Scenario: Too frequent
- **WHEN** such a user saves a schedule with cron `* * * * *`, or `0,5,10,15,20,25,30,35,40,45,50,55,56 * * * *`
- **THEN** the API answers 400 `invalid_schedule` saying schedules run at most every 5 minutes

### Requirement: Run history
Each user SHALL see the runs of reports they can view in File › Runs, newest first, filterable by report and status, in pages, with a preview of the selected run. The list SHALL show:
- the report;
- the trigger;
- the status;
- the start time and duration.

The preview SHALL show the prompt answers, each block's outcome and any failure reason. The list SHALL refresh while any shown run is queued or running.

#### Scenario: Filter by report
- **WHEN** a user opens File › Runs and filters by "Sales overview", which they can view
- **THEN** only that report's runs are listed, newest first

#### Scenario: Failure in the preview
- **WHEN** a user selects a partly failed run
- **THEN** the preview names the failed block and its reason, with Open run and Run again
