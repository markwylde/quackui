# Tasks

## 1. Cache key

- [x] 1.1 Add the WAL's size and modification time, beside the source's real path, to `fileState` in `apps/api/src/query/service.ts` (absent is null, other errors their code), and verify typecheck passes
- [x] 1.2 Verify with an integration test, for a plain and a symlinked source, that changes committed to the WAL by a closed writer (main file's size and mtime asserted unchanged, WAL asserted present) are returned uncached, including a second commit to an existing WAL, that an unchanged WAL gives a cache hit, and that a checkpoint removing the WAL misses
- [x] 1.3 Verify with an integration test that a WAL appearing, changing or being removed between execution and the second file check keeps the result out of the cache, and that an unreadable WAL state misses
- [x] 1.4 Change the existing main-file race test to alter only the main file's modification time, keeping the other fields, and verify it passes

## 2. Checks

- [ ] 2.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and confirm they pass
- [x] 2.2 Run `openspec validate --all` and confirm it passes
