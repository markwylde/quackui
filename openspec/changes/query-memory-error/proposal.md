# Proposal

## Why

A query that DuckDB stops at its memory limit is answered with `query_too_large`, "The result is too large; add filters or a limit", even when its result is one row (issue #39). The message is wrong, and it doesn't point to the limit an admin could raise.

## What Changes

- A query stopped at its memory limit answers 422 `query_out_of_memory`, with a message naming the limit in MB.
- In a batch it fails only its own query, as `query_too_large` does.
- Report blocks show that message.
- Only DuckDB's own out-of-memory errors count; an error that merely contains those words stays `query_failed`.
- `query_too_large` is left for results over the byte cap.

Out of scope: spilling to disk, which the issue lists as optional. It stays disabled.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: a separate error for the memory limit.
- `reports`: a block shows that error.

## Impact

`apps/api/src/query`, the batch outcome codes in `packages/shared`, `apps/web` block errors, `.env.example`, tests. No migration. API clients that matched `query_too_large` for memory failures see the new code.
