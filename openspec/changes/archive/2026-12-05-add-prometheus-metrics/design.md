# Design

## Context

The API is one Bun process per instance (`apps/api/src/main.ts`) that serves HTTP through `Bun.serve` routes built in `createRoutes`, and runs pg-boss workers (report runs, deliveries, cache purge) in the same process. Every route goes through `handler()` in `http.ts`, but the handler does not know the route pattern it was mounted at. Only the web service publishes a port; it forwards `/api/*` to the API and serves the SPA for everything else. Query execution funnels through `QueryService.execute` (behind a `Limiter`), cache lookups and writes through `QueryService.run`, run completion through `RunService.finish`, and delivery attempts through `DeliveryService.process`.

## Goals / Non-Goals

**Goals:**
- A scrape endpoint any Prometheus can read, with the metric families in the spec.
- Zero cost to request paths beyond a few map updates; no new dependency.

**Non-Goals:**
- Metrics for the web service, the renderer or Postgres itself (use their own exporters).
- Export pipeline metrics, per-model or per-report breakdowns, tracing.
- Pushgateway or OpenTelemetry export.

## Decisions

### D1. Small in-repo registry instead of `prom-client`
`apps/api/src/metrics.ts` implements counters, gauges and histograms with fixed label names, plus text rendering (escaping label values, `+Inf` bucket, `_sum`/`_count`). It is about 150 lines, follows the "prefer Bun built-ins" convention and avoids prom-client's Node-specific default collectors. A module-level registry is shared by the services, like prom-client's default registry; tests read deltas. Alternative: inject a registry through `AppDeps` and every service constructor — more plumbing for no behaviour gain, since there is one registry per process.

### D2. Route label from the route table
`createRoutes` already builds a `{ pattern: { METHOD: handler } }` object. After `applyTokenScopes` has run, wrap each method handler so it records `method`, the pattern key as `route`, the response status and the time until the response is returned (not the end of a streamed body), copying `access` and `tokenScope` onto the wrapper with `Object.assign` so token checks and the route coverage tests keep working. The `/metrics` route is not wrapped. Requests answered by the `fetch` fallback are counted with `route="unmatched"` inside `notFound()` in `app.ts`, which `main.ts` and the test harness both use. Methods outside the standard set are recorded as `other`. `createRoutes` must tolerate a missing `config` (tests pass `{} as AppDeps`).

### D3. Endpoint placement and access
`GET /metrics` is registered on the API outside `/api/*`, so the web proxy never forwards it (the SPA fallback answers instead). It goes through `handler({ access: "public" })` so error mapping and logging stay uniform; public access means sessions and API tokens are ignored, and the route checks `QUACKUI_METRICS_TOKEN` itself: case-insensitive `Bearer` scheme, then `crypto.timingSafeEqual` over SHA-256 digests (equal-length compare). It is not added to the token-scope table, so it is closed to API tokens by construction. `QUACKUI_METRICS=false` makes the route answer 404 like an unknown path (it stays in the route table so the route-coverage tests see one shape). Config treats an empty token as unset and rejects a non-empty token shorter than 16 characters, like `QUACKUI_RENDERER_TOKEN`. Alternative: a separate metrics port — more compose and healthcheck wiring; the existing network boundary already gives "internal". The dev stack (`compose.dev.yml`) publishes the API port, so the README says to set a token when that port is reachable.

### D4. Database-backed gauges at scrape time
Cache size, queued/running runs and pending deliveries live in Postgres and are shared by all instances, so they are read with one statement of scalar sub-selects (`count`/`sum` on `query_cache`, queued and running `report_runs`, pending `deliveries`) in a transaction with `statement_timeout` set to 2 s, and the scrape waits at most 2 s for it. Reads are single-flight and the last result is reused for 10 s, so a Postgres stall holds at most one pool connection however often Prometheus scrapes; a read still pending after 60 s (for example on a half-open connection) is abandoned and its late result ignored, so the gauges recover without a restart. On failure or timeout those families are omitted and `quackui_metrics_database_up` is 0. With several API instances each reports the same cluster-wide values; dashboards should use `max()` for them (stated in HELP text and the README).

### D5. Instrumentation points
- Queries: all DuckDB executions go through `QueryService.execute` (`run`, and batches via `prepare().run`). It times the wait for `limiter.acquire` (`quackui_query_queue_wait_seconds`) and the execution after it, and classifies the outcome as `timeout` when its signal was aborted by a deadline (run timeouts and the batch deadline abort with reason `"timeout"`), otherwise from the thrown `HttpError` code (`busy`, `query_timeout`→`timeout`, `cancelled`, `query_too_large`→`too_large`, `query_out_of_memory`→`out_of_memory`, `source_not_ready`, anything else `error`). Failures before `execute` (model load, batch deadline, batch source checks) are not executions and are not counted. Running/waiting gauges read the limiter's `running`/`queued` at scrape via a collector callback.
- Cache: `run` counts `hit`/`miss` only when a lookup happens, `writes` on insert; `purge` adds its `expired`/`trimmed` counts to the eviction counter.
- Runs: one helper `recordRunEnd(trigger, status, durationMs | null)` is called after every terminal UPDATE that returned rows: `finish` (adds `trigger` to its `RETURNING`), `cancel`/`cancelIn` for queued runs, `endLeftBehind` and `reconcile` for interrupted or lost runs, and the `skipped` insert in `ScheduleService`. Duration is observed only for runs that started.
- Deliveries: `process` records the attempt outcome (`delivered`, `cancelled`, `failed`, `retry`) with `destination_type` from the claimed row, only after the transaction recording it commits, so a failed commit that falls into the retry path is not double-counted; `retry` only when the delivery was really requeued. `reconcile` counts the interrupted attempts it ends (`failed`) or requeues (`retry`).

### D6. Histogram buckets
HTTP: 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60 s. Queries: 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120 s. Runs: 0.5, 1, 5, 10, 30, 60, 300, 900, 1800, 3600 s.

## Risks / Trade-offs

- [Unauthenticated endpoint when the API port is published (custom deployments, or `compose.dev.yml`)] → `QUACKUI_METRICS_TOKEN` and `QUACKUI_METRICS=false`, documented in the README; the default `docker-compose.yml` publishes no API port.
- [Status label cardinality] → status codes come only from the API's own responses (a few dozen values at most).
- [Counters reset on restart] → standard Prometheus semantics; `rate()` handles resets.
- [Scrape-time DB queries add load] → three aggregate queries at most every 10 s, single-flight, with a timeout.
- [Cache hit ratio reflects only single-query requests] → batched report queries never use the cache; stated in HELP text.

## Migration Plan

Additive. No migration. Enabled by default on the internal network; rollback is reverting the change or setting `QUACKUI_METRICS=false`.
