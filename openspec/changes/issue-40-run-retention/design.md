# Design

## Context

`RunService.purge` ranks finished runs partitioned by `report_id`, ordered by `queued_at DESC, id DESC`, then deletes those beyond the limit that have no pending delivery. The order and that guard stay. `report_runs.trigger` is `manual` or `schedule`; `schedule_id` is set for scheduled runs and becomes NULL when the schedule is deleted (`ON DELETE SET NULL`).

## Goals / Non-Goals

**Goals:** runs of one retention group never cause the deletion of runs of another. A disabled schedule keeps its own group.

**Non-Goals:** separate limits per origin, age-based retention, a cap on a report's total.

## Decisions

**D1. Partition by `(report_id, trigger, schedule_id)`.** Manual runs, each schedule, and runs of deleted schedules (`schedule`, NULL) each get their own ranking. Window partitions treat NULLs as equal, so the last is one bounded group. Keeping `trigger` in the key stops that group merging with manual runs. Only splitting by `trigger` was rejected: a schedule running every five minutes would still push out a monthly one's runs.

**D2. One setting.** The same limit applies to each group. A second setting adds configuration that nobody asked for.

**D3. Deleted schedules share a group.** Partitioning them by `schedule_name` was rejected: names aren't unique and can change, and repeatedly creating and deleting schedules would grow history without limit. Deleting several schedules therefore lets the next purge keep only the newest of their runs together.

## Risks / Trade-offs

- [More runs, so more stored results, up to about the limit × (schedules + 2) per report after a purge, plus runs awaiting delivery] → The limit stays configurable, and each run's stored results stay bounded by `QUACKUI_RUN_MAX_MB`.
- [The hourly query ranks by columns no index covers] → It runs once an hour over a table bounded by this retention, and already read every finished run; an index can follow if it proves slow.

## Migration Plan

None. Runs already deleted don't come back. Going back to an older version purges by report again.
