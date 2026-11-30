# Design

## Context

`QueryService.run` calls `fileState` before the cache lookup and again before storing; the first result goes into the key and the two are compared. It stats only the source path. Queries attach the source's real path read-only (`packages/catalog/src/open.ts`), and DuckDB replays `<real path>.wal` when attaching. Report batches use the stricter `batchSourceState`, which includes the WAL.

## Goals / Non-Goals

**Goals:** a committed change held only in the WAL changes the key, and the existing before/after comparison covers the WAL.

**Non-Goals:** sharing one state between `fileState` and `batchSourceState`. The batch identity holds device, inode and ctime, and throws on containment; in the key it would drop entries whenever a file is touched without its data changing.

## Decisions

- **Extend `fileState`** with the WAL's size and modification time. An absent WAL (`ENOENT`) is null; any other stat error is recorded as its code, so an unreadable WAL never matches an entry made without one. DuckDB can't attach a file whose WAL it can't read, so nothing is stored under such a state. Both the key and the storing check use it, so nothing else changes.
- **Look beside the real path.** DuckDB sources may be symlinks and are attached by real path, so the WAL is `<realpath>.wal`, with the suffix before the first `?` if the path has one, as DuckDB does. Report batches share that rule. A source that can't be resolved is recorded as such, not as having no WAL. Using the link's own path would miss it.
- **Read the WAL's state before the main file's.** Read the other way round, a checkpoint in between would pair the old main file with an absent WAL and match an entry from before the commit. In this order an unchanged main file proves no checkpoint had happened when the WAL was read.
- **Metadata rather than content hashing**, as for the main file: cheap and consistent.
- **No engine version bump**: the key's shape changes, so old entries no longer match.

## Risks / Trade-offs

- [A checkpoint moves the WAL into the main file without changing data, causing one cache miss] → harmless; the query runs again.
- [Two more file system calls per source per query] → negligible next to the cache lookup.
- [Parquet sources have no WAL] → their state is null; an unrelated `x.parquet.wal` would at worst cost a cache miss, so no format check is needed.
- [Size and modification time can match across different contents, and a file can change after it is sampled] → the same limit as for the main file; callers needing fresh data bypass the cache.
- [A query racing a checkpoint reads main and WAL state at different moments] → a result is stored only if the state before and after agree.
