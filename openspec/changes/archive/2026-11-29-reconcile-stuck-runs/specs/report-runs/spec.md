# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
