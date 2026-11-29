# Proposal

## Why

An ordinary data refresh changes a file's size and modification time. The next scan then marks the source `pending`, and every query on it fails with 409 `source_not_ready` until introspection finishes, which can take five minutes. The schema is usually the same, so there is no reason to stop answering (issue #34).

## What Changes

- A ready source whose file changed stays `ready` while its catalog and statistics are read again, if its structure is the same.
- The scan first compares the structure of every changed file, which is quick. A source blocks queries only when its structure changed or the file can't be read.
- Sources that are blocked are introspected before sources that are only being refreshed.
- A refresh interrupted by a restart is picked up by the next scan.

Out of scope: sources with outdated catalog evidence keep their current flow, and sources in `pending`, `missing` or `error` still block queries.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `data-sources`: when a changed file keeps its source `ready`, and when it does not.
- `query-engine`: queries are answered while a source's statistics are refreshed.

## Impact

- `apps/api/src/sources` (scan and worker), `packages/catalog` (structure-only read), one migration adding a column to `sources`.
- No change to API shapes or the web app.
