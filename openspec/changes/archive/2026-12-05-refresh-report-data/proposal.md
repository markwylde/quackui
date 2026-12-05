# Proposal

## Why

Per-block “Computed” labels take up space and expose different cache ages across the same report. Reading has a refresh command, while Editing lacks a way to recalculate the entire report in one action.

## What Changes

- Put **Refresh Data** on the Home ribbon in Editing and Reading. Read the current data in the model's connected DuckDB files and recalculate all runnable blocks, including crosstab totals.
- Publish fresh results and block-specific errors together. Keep the previous results when the batch fails, including when a source changes during refresh.
- Replace per-block computation timestamps with a report footer that shows progress and the last refresh for the current view, including any block errors. Keep pagination and truncation messages where users need them.
- Keep refresh transient and scoped to the open report, including unsaved edits or applied prompts and drill state. **Run now** continues to save a snapshot in History.

## Capabilities

### New Capabilities

### Modified Capabilities

- `reports` covers the ribbon action, coordinated result updates, footer status, and failure behavior in live reports.
- `query-engine` supports ordered query outcomes, source stability checks, and batch-wide request, response, and execution limits.

## Impact

Report rendering, both report document modes, and the existing browser refresh command will share the same refresh behavior. The query API and shared contracts will add a batch operation that reuses the read-only query engine.
