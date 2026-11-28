# Design

## Context

`BlockBody` uses `blockQueries` and TanStack Query to load each block independently. The Reading ribbon and `reports.refresh` invalidate active queries by model ID. The cache keys are shared across documents, and a crosstab can make four requests. See [the proposal](proposal.md) for the motivation.

The query service already has a path for executing specs against one loaded model version. The saved-run service uses it and adds job status, History, and snapshot storage. Editing renders a debounced draft preview, so its visible query inputs can briefly lag behind the actual draft.

## Goals / Non-Goals

- Use one refresh operation across the ribbon, browser commands, and results in each report document.
- Preserve ordinary block previews, pagination feedback, and existing error handling outside an explicit refresh.
- Scope the action to reads of the registered DuckDB sources and transient report results. Source discovery, ingestion, and persisted run snapshots are separate operations.

## Decisions

### Reuse the query executor in a bounded batch

Add `POST /api/models/:id/query/batch` with shared schemas for `expectedModelVersion` and an ordered list of up to 80 `QuerySpec` values, derived from the report block limit times four query parts. Use the viewer handler's existing session and origin checks. Add an 8 MiB byte limit to its body reader for this endpoint. Reject oversized declared lengths and count the actual streamed bytes before parsing, including requests without a length.

Load the current model once and compare it with the version attached to the frontend's actual definition. On mismatch return 409 `model_version_mismatch` with the current version. Reload the model query on the client, keep the dirty draft, and let ordinary validation flag affected fields. Once the new model loads, use versioned document previews and build the next explicit refresh against it.

Compile all specs up front against the loaded version so each invalid query gets a diagnostic. Reuse `QueryService.prepare`, the execution limiter, per-query timeout, cancellation, and read-only containment checks. Execute one query at a time per batch to avoid flooding the shared queue. Return outcomes in request order with one server-generated `completedAt`. Each outcome holds either a `QueryResult` or the existing code, message and structured details for `invalid_query` or per-query `query_too_large`. All other errors fail the batch and preserve the existing HTTP code and details. Include the spec index for errors tied to one query. Carry the existing 503 `busy` and `Retry-After` behavior through the public proxy.

Use a dedicated `QUACKUI_QUERY_BATCH_MAX_RESULT_MB` budget of 128 MiB by default, in addition to the existing per-query budget. Account for serialized outcomes, including the envelope, as results are staged. On overflow return 422 `batch_result_too_large` with the byte limit and up to three largest staged results by spec index, including the result that crossed the limit. Map those indexes to block names in the UI and give guidance for reducing the result.

Use `QUACKUI_QUERY_BATCH_TIMEOUT_S`, default 120 seconds, as the whole-batch deadline from admitted execution through final source checks and response staging. It includes time waiting for worker slots. Combine that deadline with the request cancellation signal, apply the remaining budget to each query, and check it between stages. Return 504 `query_timeout` on deadline and stop starting queries. Keep a single JSON request and response. For the batch route, disable the shorter server idle timers on both hops and use the API deadline as the execution bound. Pass the same timeout setting to the API and public web service. Set the proxy fetch idle budget to the configured deadline plus a ten-second response margin, forward disconnect cancellation, and preserve the API's terminal response.

The transient batch pins model state and coordinates publication without creating a saved run. It bypasses the shared result cache on both reads and writes.

### Check the sources throughout the batch

Capture the filesystem identity and change metadata of each registered source file and its adjacent `.wal` before execution. Record absence explicitly for a WAL. Compare the baseline between queries, after the final query, and when an execution error could have been caused by a source change. Include canonical path, device, inode, size, and high-resolution modification and change times. Apply existing containment rules to both file paths. A detected change rejects the batch with retryable 409 `source_changed`. A compatible data-only update completed before the batch is visible without a catalog rescan.

This uses the current read-only workers against stable files. Metadata comparisons detect ordinary file edits and atomic replacements. Strict isolation from arbitrary concurrent file churn would require a pinned data snapshot across the connected sources.

### Publish one set of results in the report document

Build the batch from the current view with `blockQueries`. In Editing, flush the draft preview debounce as refresh starts so the canvas and batch use the same inputs. Hold previously displayed results only for unchanged block inputs. Reading uses applied prompt answers and each block's drill state. Map each block part to its spec index and deduplicate identical specs. Group crosstab cells and enabled totals as one display outcome. If any part fails, render its diagnostic in place of the grid.

Keep refresh state in the open report. During refresh, pause ordinary preview publication, including on first load. Cancel in-flight preview requests owned by the document and let shared requests continue for their other observers. If the batch fails, retain matching displayed results and resume ordinary loads for blocks that had no result. Change or close the effective view and the old pending batch is cancelled or ignored. Check both the request identity and the effective query inputs before publication so returning to earlier inputs cannot revive an obsolete response. Layout and formatting changes preserve matching data.

Commit block outcomes and the server timestamp in one document state update, replacing the previous batch to bound retention. Index the committed outcomes by model version and each block's complete effective query plan so unchanged blocks retain fresh results through edits and drills. Use the full view's query plan to decide when its timestamp applies. Returning to the last refreshed inputs restores those outcomes and their timestamp. Once the document has a committed refresh, missing or superseded plans use document-scoped ordinary reads that bypass the prior shared preview result on first load. Subsequent reads can reuse their document-scoped preview cache. Existing shared previews still serve other open reports.

Use the existing `reports.refresh` command ID and the same operation as the ribbon. Return `refreshed: true` after publication when at least one block refreshed, alongside optional `failedBlockIds` for partial success. Return `no_ready_blocks` when nothing can run, `no_blocks_refreshed` with failed block IDs when every block failed, and `superseded` when its view changed before commit. Propagate the API code for a batch-wide failure. Have result inspection use the active document's outcomes so it agrees with the canvas. Retire `refreshModelQueries` and its one-shot bypass state when no callers remain.

### Use the report status bar

Use the existing status bar in Editing and Reading. Show **Refreshing data…** while pending, with indeterminate progress. Show **Not refreshed yet** on initial load and **Current view not refreshed** when inputs differ from the last published batch. When a matching batch yields fresh data, show the server completion time and the failed block count when applicable. Use the relative-time helper and keep the displayed age current. Surface batch errors using the existing accessible error presentation and retain the timestamp for matching previous results. Preserve snapshot metadata in Run documents and keep live table truncation text, crosstab pagination, and result-limit notices.

## Risks / Trade-offs

- A large report may hit the batch deadline or response limit. Keep staging bounded and report the limit so users can reduce the amount of data or administrators can tune the batch budget.
- A busy source writer or batch failure can leave an older view on screen. The failure explains why the new results were discarded, and retry reads the then-current files.
- An edit can race a refresh response. Match results to the current query inputs before publishing and test that late responses cannot overwrite newer results.
