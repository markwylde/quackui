## MODIFIED Requirements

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
