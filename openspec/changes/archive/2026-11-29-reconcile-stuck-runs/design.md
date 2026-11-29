# Design

## Context

See proposal.md - Why. `RunService.active` maps the ids of runs this process is executing to their abort controllers. `execute` adds the entry only after claiming the run (`queued` to `running`) and removes it when done. There is a single API instance; startup reconcile already relies on that. Reconcile runs every minute.

## Goals / Non-Goals

**Goals:** decide "nothing is executing this run" without a false positive.

**Non-Goals:** several API instances; retrying the final write so the real result is kept; stopping a run whose execution hangs.

## Decisions

**D1. `active` is the truth.** A `running` row whose id isn't in `active` has no executor. Using the pg-boss job's state instead was rejected: an expired job may still have code executing, and a job can look active after its handler threw while the database was down. A heartbeat column was rejected: it needs a migration and writes, and only helps with several instances.

**D2. Register before claiming.** `execute` adds its entry before the claiming update and removes it in a `finally` that also covers the claim. So no row is ever `running` without an entry while it is being executed, and a claim that committed but reported an error is repaired too. If the id is already registered, `execute` returns without touching it, so a duplicate delivery can't drop the first execution's entry. Reconcile selects `running` ids first and checks `active` after; the update is still conditional on `status = 'running'`, so a run that ends in between is left alone.

**D3. One API process executes runs.** This is already required: startup fails every running run. Stop-before-start replacement (what Compose does) keeps it true. As a guard, only runs started at least 30 seconds ago are considered, as for queued runs. This isn't needed for correctness in one process; it keeps brief overlaps (tests with several services on one database) from ending fresh runs, and doesn't make longer overlaps safe.

**D4. One helper for startup and periodic.** Both lock the schedule, end the run, end its running queries, add a log line and call `afterRun` in one transaction, all through that transaction and only if the conditional update changed the run, so racing with `finish`, a cancel or another reconcile has one winner, and an error rolls everything back for the next attempt (except inside `afterRun`, which contains its own, so a delivery problem never changes a run's status). A requested cancel wins, as in `finish`. The message is "The run was interrupted by a restart" at startup and "The run stopped before its result could be recorded" otherwise. Startup takes every running run with no grace, and keeps its blanket cleanup of running queries, for queries left behind by runs that had already ended; a run it couldn't end keeps its queries for the next attempt.

**D5. Isolation.** Each run is ended in its own transaction; an error is logged and the next run is tried. `duration_ms` is an integer, which overflows after 24.8 days, so the helper caps it at the maximum rather than failing forever on an old run. A wider column would need a migration for a value nobody reads precisely.

## Risks / Trade-offs

- [The real result is lost even if every block succeeded] → Recorded queries keep their results; the status can't be known after the fact.
- [Two API instances would end each other's long runs] → Unsupported already; startup reconcile does the same.
