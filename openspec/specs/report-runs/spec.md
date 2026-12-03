# report-runs Specification

## Purpose
TBD - created by archiving change runs-and-schedules. Update Purpose after archive.

## Requirements

### Requirement: Run contents
A run SHALL execute every set-up block of a report as saved, with its prompts answered, against fresh data that bypasses the result cache. Every query SHALL use one model version, fixed when the run starts. A run SHALL record:
- the trigger, report revision, model version, labels and answers;
- its status and queue, start and finish times;
- per query: block, part, SQL, parameters, duration, rows, and the result or error;
- a log.

Blocks not set up SHALL be skipped and logged.

#### Scenario: A manual run is recorded
- **WHEN** an editor runs a report with a table and a crosstab, with Year answered 2024
- **THEN** the run succeeds and records the table's query and the crosstab's cell and totals queries, each with its SQL, parameters, duration and rows, the answer Year = 2024, and a log from queued to finished

### Requirement: Run status
A run SHALL be `queued`, then `running`, then one of the following, judged by block (a block fails when any of its queries fails or it is invalid):
- `succeeded`: every run block worked;
- `partial`: some run blocks failed and others worked;
- `failed`: the run could not do its work (see Run failures);
- `cancelled`.

A scheduled turn that is not run SHALL be `skipped` with the reason.

#### Scenario: One block fails
- **WHEN** a report runs and one block's query times out while the others succeed
- **THEN** the run is `partial`, that block shows the timeout error, and the other blocks keep their results

#### Scenario: Nothing set up
- **WHEN** a report whose only block has no fields is run
- **THEN** the run is `failed` with `nothing_to_run`

#### Scenario: Model needs review
- **WHEN** a report runs while its model needs review
- **THEN** the run is `failed` with `model_needs_review` and no results

### Requirement: Run failures
A run SHALL be `failed` with a code when:
- every run block failed;
- no block was set up (`nothing_to_run`);
- it was refused before its first query, for example `model_needs_review`;
- it ran past `QUACKUI_RUN_TIMEOUT_S` (`run_timeout`);
- an API restart interrupted it, or its result could not be recorded (`interrupted`).

A run with a requested cancel that ends for the last reason SHALL be `cancelled` instead.

#### Scenario: Restart mid-run
- **WHEN** the API restarts while a run with no requested cancel is running
- **THEN** after startup that run is `failed` with `interrupted`

#### Scenario: Result can't be recorded
- **WHEN** a run with no requested cancel ends but neither its result nor the fallback failure can be written
- **THEN** once the database is available again that run becomes `failed` with `interrupted`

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

### Requirement: Scheduled runs
An enabled schedule SHALL start a run at each time its cron gives in its time zone, with its answers, through pg-boss. Each turn SHALL start at most one run. Turns missed while QuackUI was down SHALL not run. Schedules SHALL be registered with pg-boss when saved, removed when deleted or disabled, and reconciled on startup and every few minutes. If the schedule's previous run is still queued or running, that turn SHALL be recorded as `skipped`.

#### Scenario: A schedule fires
- **WHEN** a schedule's time comes
- **THEN** a run starts with the trigger naming the schedule and using the schedule's answers

#### Scenario: Overlap
- **WHEN** a schedule fires while its previous run is still running
- **THEN** a `skipped` run is recorded, saying the previous run was still going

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

### Requirement: Run retention
An hourly job SHALL keep the finished runs queued last, up to `QUACKUI_RUN_RETENTION` (default 100), separately for a report's manual runs, the runs of each of its schedules (skipped turns included), and the runs of its deleted schedules together. It SHALL delete older ones, but never queued or running runs, nor a run with a pending delivery.

Deleting a report SHALL delete its runs and schedules and remove the schedules from pg-boss.

#### Scenario: Many manual runs
- **WHEN** a report has a schedule with no more finished runs than the limit, and more finished manual runs than the limit, all newer
- **THEN** the hourly job deletes the oldest manual runs beyond the limit and no scheduled run

#### Scenario: Frequent and rare schedules
- **WHEN** one schedule of a report has more finished runs than the limit and another has fewer, all older
- **THEN** only the first schedule's oldest runs are deleted

#### Scenario: Deleted schedules
- **WHEN** two schedules of a report are deleted and together their runs exceed the limit
- **THEN** the newest of their runs are kept up to the limit, and manual runs and other schedules' runs are unaffected

#### Scenario: Pending delivery
- **WHEN** a run beyond its group's limit has a pending delivery
- **THEN** the job keeps it, and deletes it once the delivery is no longer pending

#### Scenario: Report deleted
- **WHEN** an editor deletes a report that has runs and a schedule
- **THEN** its runs and schedule are gone and the schedule never fires again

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

### Requirement: Hidden runs
A run of a report the user cannot view SHALL NOT be listed, and its details, results and cancel endpoints SHALL answer 404.

#### Scenario: Pages with hidden runs
- **WHEN** many newer runs belong to reports the user cannot view
- **THEN** pages are still full of viewable runs and paging reaches all of them

### Requirement: Runs of tabs and sections
A run SHALL execute the set-up data blocks of every tab and record results so its document can show tabs and sections as run. Text and image blocks SHALL not be executed, logged as not set up, or counted when judging run status; a report with no set-up data block SHALL still fail with `nothing_to_run`. The run document SHALL show the text and images as run.

#### Scenario: Run a tabbed report
- **WHEN** a two-tab report with a sectioned tab and a text block is run and the text is later edited
- **THEN** the run shows both tabs, the sections as recorded and the original text

#### Scenario: Only content
- **WHEN** a report holding only text and images is run
- **THEN** the run fails with `nothing_to_run`

### Requirement: Omitted section results
When a run does not keep a sectioned block's rows because of its storage budget, it SHALL show that block as not kept and SHALL warn that the tab's section list may be incomplete.

#### Scenario: Budget exceeded
- **WHEN** one sectioned block's rows are dropped
- **THEN** the run's tab warns that sections may be missing

### Requirement: Recorded section limits
A run SHALL record which sections each block's Max rows cut, and its document SHALL show the same notes as the viewer would.

#### Scenario: Reopen a run
- **WHEN** a run whose top 3 table was cut for North is reopened
- **THEN** North's table says it was cut and other sections don't

### Requirement: Runs nothing is executing
Every minute, without a restart, the API SHALL end the runs that have been `running` for at least 30 seconds and that it is not executing, as it does at startup for runs a restart interrupted. A run's unfinished queries SHALL end with it, and its log SHALL say why. A run it can't end SHALL be tried again the next time and SHALL NOT keep others from ending. A run still being executed SHALL NOT be affected, however long it takes.

#### Scenario: Schedule resumes
- **WHEN** a scheduled run was left `running` with nothing executing it, and reconcile has ended it
- **THEN** the schedule's next turn is not `skipped` because of that run

#### Scenario: Failure notice
- **WHEN** reconcile fails a left-behind scheduled run whose deliveries have failure notices on
- **THEN** its failure notices are queued as for any failed run

#### Scenario: Long run
- **WHEN** reconcile happens while a run is still being executed
- **THEN** that run is unchanged and finishes with its own result

#### Scenario: Cancelled before its result was lost
- **WHEN** a left-behind run had a cancel requested
- **THEN** it becomes `cancelled`, its unfinished queries are `cancelled`, and no failure notice is sent

#### Scenario: Cancelled before a restart
- **WHEN** the API restarts while a run with a requested cancel is running
- **THEN** after startup that run is `cancelled`

#### Scenario: One run can't be ended
- **WHEN** ending one left-behind run fails
- **THEN** other left-behind runs are still ended, and that run is tried again the next time

#### Scenario: Very old run
- **WHEN** a run was left behind more than 25 days ago
- **THEN** it is ended like any other

#### Scenario: Unfinished query
- **WHEN** a left-behind run with a query still marked running is failed
- **THEN** that query is an error with `interrupted`

### Requirement: Runs keep their formats
A run SHALL show and export its values in the report formats it was run with and the model defaults recorded with its results, even after the report or model changes.

#### Scenario: Model default changed later
- **WHEN** Net amount's model default changes from Currency GBP to Number after a run
- **THEN** that run still shows `£` values, and a new run shows plain numbers
