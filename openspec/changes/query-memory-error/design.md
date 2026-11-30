# Design

## Context

The query worker maps any DuckDB message matching `/out of memory|memory limit/i` to its `too_large` reply, which it also uses for the byte cap. Reproduced with the bundled DuckDB at a 64 MB limit: distinct count, group by, sort, join, `list` and `string_agg` all fail with a message starting `Out of Memory Error: `. Other errors keep their own prefix and can quote data (`Conversion Error: Could not convert string 'out of memory' to INT32`). The errors are plain `Error`s, so the message is the only evidence. Errors while opening sources are all reported as `containment`, with their message wrapped.

## Goals / Non-Goals

**Goals:** one accurate, precise classification of memory failures, carried to every place query errors are shown.

**Non-Goals:** spilling. It needs a writable directory shared fairly between concurrent queries, clean-up after a killed worker, and an exception to the sandbox's external access rule, so it deserves its own change. Memory failures while a source is opened also stay as they are: opening a DuckDB or Parquet file works with a limit of 1 MB, and the smallest configurable limit is 64 MB. A large WAL to replay was not tried.

## Decisions

**D1. Match the prefix.** `/^Out of Memory Error:/` on the message of an error raised while the query runs. The loose pattern was rejected because it misreports errors that quote data.

**D2. New worker reply and API code.** The reply `out_of_memory` maps to `HttpError(422, "query_out_of_memory")`. 422 matches `query_too_large`: the request is valid but can't be served within its limits, and repeating it won't help. Not 503 or 507, which invite retries.

**D3. The API writes the message.** The limit is known there and runs and exports store or show the message as it is: "The query needs more memory than its limit of N MB; add filters or use fewer fields". N is `QUACKUI_QUERY_MEMORY_MB`, so it matches the setting. DuckDB's text is logged as a warning, not sent: it suggests settings users can't change. The block error in the web app shows the API's message without a retry.

**D4. Batch code.** `query_out_of_memory` joins `BLOCK_ERRORS` and the batch outcome enum in `packages/shared`.

## Risks / Trade-offs

- [DuckDB could change the prefix] → A test runs real queries out of memory, so an upgrade that changes it fails CI.
- [A web tab loaded before an upgrade rejects a batch containing the unknown code] → Accepted: it clears on reload, as with earlier added codes.
- [DuckDB may use the same error when the machine, not the limit, runs out; the message then blames the limit] → Accepted: such failures were not reproduced, so nothing reliable is known to tell them apart by, and they were misreported before too.
- [The `reports` delta adds a requirement rather than changing `Block problems and freshness`] → The open change `refresh-report-data` rewrites that one; a separate requirement doesn't depend on which is archived first.
