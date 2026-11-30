# Proposal

## Why

The result cache key covers a DuckDB file's size and modification time but not its write-ahead log. A change that is committed but not yet checkpointed lives only in the `.wal`, so a query can be answered with a result cached before the change (issue #37). Report batches already account for the WAL.

## What Changes

- The result cache key of single queries includes the size and modification time of each source's WAL, or that there is none.
- A result is not stored if a source's WAL changed while the query ran.
- Entries cached before the upgrade are not reused; they expire and are purged as usual.

Out of scope: how scans notice changed sources, and what report batches compare, beyond finding the WAL of a path containing `?`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: the "Result cache" requirement covers the WAL in the key and in the check before storing.

## Impact

- `apps/api/src/query/service.ts` (`QueryService.fileState`, used by `run`) and `apps/api/test/query.test.ts`.
- No API, schema, migration, configuration or dependency changes.
