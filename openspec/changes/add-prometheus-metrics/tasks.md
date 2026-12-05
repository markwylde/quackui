## 1. Registry and endpoint

- [x] 1.1 Add `apps/api/src/metrics.ts`: counter, gauge and histogram with fixed label names, scrape-time collectors, and Prometheus text rendering (HELP/TYPE, label escaping, cumulative buckets with `+Inf`, `_sum`, `_count`) plus `process_*` metrics; verify with unit tests in `apps/api/test/metrics.test.ts` covering rendering, escaping and histogram buckets.
- [x] 1.2 Add `QUACKUI_METRICS` (default true) and `QUACKUI_METRICS_TOKEN` (empty = unset, otherwise at least 16 characters) to `config.ts`, `docker-compose.yml` and `.env.example`; verify in `config.test.ts` including the too-short error.
- [x] 1.3 Register `GET /metrics` through `handler({ access: "public" })` with a case-insensitive `Bearer` constant-time check when a token is set, 404 when disabled; add it to the `ROUTES` table in `access.test.ts`; verify with integration tests: 200 + content type, 401 without/with wrong token, 200 with the right token (lower-case scheme), 401 with a valid admin API token or session, 404 when disabled.
- [x] 1.4 Add the database-backed gauges (cache entries/bytes, `quackui_report_runs_active`, `quackui_deliveries_pending`) with a timeout, single-flight and a 10 s reuse window, and `quackui_metrics_database_up`; verify with an integration test of the values and a test against an unreachable database that the scrape answers 200 with `quackui_metrics_database_up 0` and concurrent scrapes start one read.

## 2. HTTP metrics

- [x] 2.1 After `applyTokenScopes`, wrap every method handler in `createRoutes` (except `/metrics`) to record `quackui_http_requests_total`, `quackui_http_request_duration_seconds` and `quackui_http_requests_in_flight` with the route pattern as label, copying `access`/`tokenScope`; count `notFound()` as `route="unmatched"`; verify with integration tests that `/api/reports/:id` is the label for concrete ids, unknown paths use `unmatched`, 401 responses are counted with their status, scrapes are not counted, and existing `tokens.test.ts`/`access.test.ts` still pass.
- [x] 2.2 Verify the web proxy never serves metrics: a `apps/web` server test that `/metrics`, `/api/%2e%2e/metrics` and `/api/..%2fmetrics` do not reach an upstream `/metrics`.

## 3. Query and cache metrics

- [x] 3.1 Instrument `QueryService.execute` with `quackui_query_executions_total{outcome}`, `quackui_query_queue_wait_seconds` and `quackui_query_duration_seconds{outcome}` (from slot acquisition), and expose the limiter's running/waiting counts as gauges; verify with integration tests for an `ok` query and a timed-out query, and a unit test for `busy`.
- [x] 3.2 Instrument cache lookups (`hit`/`miss`), writes and purge evictions (`expired`/`trimmed`) with HELP text noting batches bypass the cache; verify with an integration test that runs a query twice and checks miss, write, then hit, and that `cache: "refresh"` counts no lookup.

## 4. Run and delivery metrics

- [x] 4.1 Add `recordRunEnd` and call it from `finish` (trigger from `RETURNING`), `cancel`/`cancelIn`, `endLeftBehind`, `reconcile` and the skipped insert in `ScheduleService`; verify in `runs.test.ts` that a manual run counts `trigger="manual",status="succeeded"` and a cancelled queued run counts `cancelled`.
- [x] 4.2 Record `quackui_delivery_attempts_total{type,outcome}` in `DeliveryService.process` after each outcome commits, and in `reconcile` for interrupted attempts; verify in `deliveries.test.ts` for a delivered email and a webhook retry.

## 5. Docs and checks

- [x] 5.1 Add a README "Monitoring" section: scrape target `api:3000/metrics` on the compose network, the token and disable variables, the dev stack's published port, `max()` for database gauges, and the metric list.
- [x] 5.2 Verify no label carries identifiers or free text: a test scrapes after exercising reports, queries, runs, a 401, an unmatched path and a cancelled request, and asserts every label value matches the allowed sets in the spec.
- [x] 5.3 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; all pass.
