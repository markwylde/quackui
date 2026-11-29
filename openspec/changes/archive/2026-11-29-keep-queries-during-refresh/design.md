# Design

## Context

`SourcesService.reconcile()` writes the new size and modification time and moves a changed `ready` source to `pending`; `introspectPending()` then reads pending sources one by one. `QueryService.load()` requires `ready`. Only one instance scans at a time (`LOCKS.sourcesScan`). The schema fingerprint covers structure only: tables, columns and keys.

## Goals / Non-Goals

**Goals:** keep `ready` sources with an unchanged structure answering; find structure changes promptly.

**Non-Goals:** checking file structure on every query; changing the lifecycle of new, missing, errored or evidence-outdated sources; new source statuses or API fields.

## Decisions

**D1. A `needs_refresh` column, not a new status.** `sources.needs_refresh boolean NOT NULL DEFAULT false`. `reconcile()` sets it instead of `pending` when a ready source with current evidence changed. `ready` keeps its meaning for queries, model saves and the UI. A new enum value would touch every `status = 'ready'` check; keeping the old size and modification time until the refresh ends would lose changes made in between.

**D2. Check structure first, for all changed sources.** A new worker operation `structure` opens the file with the same containment and sandbox rules as introspection, reads structure without statistics, and the result's fingerprint is compared with the stored one. Equal: leave ready. Different, no stored fingerprint, failure or no answer in 30 seconds: `pending`, so the full introspection of the same scan decides between `ready` and `error` and one place reports read errors. All flagged sources are checked before any full introspection, so a slow refresh does not delay finding a schema change in another file. The check holds the per-source lock and only updates a row that is still `ready` and flagged.

**D3. Full introspection unchanged.** `introspectOne()` also accepts `ready` rows with `needs_refresh`. It replaces catalog, statistics and fingerprint in one transaction, as today, and clears the flag on success. A structure changed between check and introspection therefore gets its new fingerprint, and models on it report `model_needs_review`. Pending rows go before flagged ones. The flag is written in the same statement as the new size and modification time, matters only while `ready`, and survives `missing` and `error`, whose next introspection clears it. A file replaced during a scan differs from the recorded size and modification time, so the next scan handles it.

**D4. A failed refresh is an `error`.** This keeps today's rule for every failure, including a timeout. It includes an introspection whose result can't be stored; the scan then goes on with the other sources. Staying ready would leave join-key uniqueness unverified without limit.

## Risks / Trade-offs

- [A join key can lose its uniqueness in the new data, so a query can double-count until the refresh ends] → Accepted in issue #34: answering continues while statistics are refreshed. The same gap already exists between a file change and the next scan (10 minutes). Each refresh ends within the introspection timeout, in `ready` with new evidence or in `error` (D4); refreshes are serial, so several large files add up. This applies to scheduled runs, alerts and deliveries as well as to open reports.
- [Structure changes are noticed only by the scan] → As today; a query on a changed file in between can fail in DuckDB.
- [The file is opened twice on a change] → The structure read takes no table scan.

## Migration Plan

One additive migration. Rolling back leaves an unused column; a source flagged at that moment is not refreshed by the old version until its file changes again (touch the file to force it).
