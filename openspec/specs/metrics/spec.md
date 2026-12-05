# metrics Specification

## Purpose

Gives operators Prometheus metrics for the API (requests, queries, the result cache, report runs and deliveries) so they can monitor and alert on QuackUI, without exposing the endpoint publicly or leaking sensitive data through labels.

## Requirements

### Requirement: Prometheus endpoint
The API SHALL serve `GET /metrics` in the Prometheus text exposition format (`text/plain; version=0.0.4`), with `# HELP` and `# TYPE` lines for every metric family. All metric names SHALL start with `quackui_` except the standard `process_*` families.

#### Scenario: Scrape
- **WHEN** a client requests `GET /metrics` from the API service
- **THEN** it receives 200 with content type `text/plain; version=0.0.4` and a body that parses as Prometheus text format

#### Scenario: Process metrics
- **WHEN** the endpoint is scraped
- **THEN** the body includes `process_start_time_seconds`, `process_resident_memory_bytes` and `process_cpu_seconds_total`

### Requirement: Endpoint is internal by default
The metrics endpoint SHALL NOT be reachable through the web service's public origin; it SHALL only be served by the API service directly.

#### Scenario: Not proxied
- **WHEN** a browser requests `/metrics` on the web origin
- **THEN** the web service answers with the single-page app and no metrics

#### Scenario: No traversal through the proxy
- **WHEN** a client requests an encoded path such as `/api/%2e%2e/metrics` or `/api/..%2fmetrics` on the web origin
- **THEN** no metrics are returned

### Requirement: Optional bearer token
When `QUACKUI_METRICS_TOKEN` is set to a non-empty value, the endpoint SHALL require `Authorization: Bearer <token>` matching it (scheme case-insensitive, token compared in constant time) and answer 401 otherwise. A non-empty token SHALL be at least 16 characters or the API refuses to start. An empty value means no token.

#### Scenario: Token required
- **GIVEN** `QUACKUI_METRICS_TOKEN` is set
- **WHEN** a client scrapes without a bearer token or with a different one
- **THEN** it receives 401 and no metrics

#### Scenario: Token accepted
- **GIVEN** `QUACKUI_METRICS_TOKEN` is set
- **WHEN** a client scrapes with `Authorization: bearer <token>`
- **THEN** it receives 200 with the metrics

#### Scenario: No token configured
- **GIVEN** `QUACKUI_METRICS_TOKEN` is unset or empty
- **WHEN** a client scrapes the API service directly
- **THEN** it receives 200 with the metrics

#### Scenario: Token too short
- **WHEN** the API starts with a `QUACKUI_METRICS_TOKEN` shorter than 16 characters
- **THEN** it exits with a configuration error naming the variable

### Requirement: Sessions and API tokens do not grant access
Signed-in sessions and API tokens SHALL NOT grant access to the metrics endpoint in place of the metrics token.

#### Scenario: API token refused
- **GIVEN** `QUACKUI_METRICS_TOKEN` is set
- **WHEN** a client scrapes with a valid admin API token as the bearer token
- **THEN** it receives 401

#### Scenario: Session refused
- **GIVEN** `QUACKUI_METRICS_TOKEN` is set
- **WHEN** a signed-in admin requests `/metrics` with their session cookie only
- **THEN** it receives 401

### Requirement: Metrics can be disabled
`QUACKUI_METRICS=false` SHALL turn the endpoint off; it is on by default.

#### Scenario: Disabled
- **GIVEN** `QUACKUI_METRICS=false`
- **WHEN** a client requests `GET /metrics`
- **THEN** it receives 404

### Requirement: Bounded, non-sensitive labels
Every label SHALL take values from a small fixed set: route patterns, HTTP methods, status codes and named outcomes. Labels SHALL NOT carry raw URL paths, query strings, IDs of users, reports, models, sources, schedules or destinations, names, email addresses, SQL, or error messages.

#### Scenario: Path parameters are not labels
- **WHEN** requests are made to `/api/reports/<id>` for many different reports
- **THEN** they are counted under the single route label `/api/reports/:id`

#### Scenario: Unknown paths share one label
- **WHEN** requests are made to many paths the API does not serve
- **THEN** they are counted under the route label `unmatched`

### Requirement: HTTP metrics
The API SHALL expose `quackui_http_requests_total{method,route,status}` (counter), `quackui_http_request_duration_seconds{method,route}` (histogram, time until the response starts) and `quackui_http_requests_in_flight` (gauge) for every API request except scrapes of `/metrics` itself.

#### Scenario: Request counted
- **WHEN** a client sends `GET /api/health` and it answers 200
- **THEN** `quackui_http_requests_total{method="GET",route="/api/health",status="200"}` increases by 1 and the duration histogram records one observation for that method and route

#### Scenario: Error status counted
- **WHEN** a request is refused with 401
- **THEN** it is counted with `status="401"`

#### Scenario: Scrapes not counted
- **WHEN** `/metrics` is scraped
- **THEN** no `quackui_http_requests_total` series with `route="/metrics"` appears

### Requirement: Query metrics
The API SHALL expose, for every query execution against DuckDB, `quackui_query_executions_total{outcome}` (counter) and, for executions that obtained a query slot, `quackui_query_queue_wait_seconds` and `quackui_query_duration_seconds{outcome}` (histograms, duration measured from slot acquisition), plus `quackui_query_running` and `quackui_query_waiting` gauges. Outcomes SHALL be one of `ok`, `timeout`, `cancelled`, `busy`, `too_large`, `out_of_memory`, `source_not_ready`, `error`.

#### Scenario: Successful query
- **WHEN** a query runs to completion
- **THEN** `quackui_query_executions_total{outcome="ok"}` increases by 1 and `quackui_query_duration_seconds{outcome="ok"}` records one observation

#### Scenario: Timed-out query
- **WHEN** a query exceeds the query timeout
- **THEN** `quackui_query_executions_total{outcome="timeout"}` increases by 1

#### Scenario: Refused when busy
- **WHEN** every query slot and the waiting line are full
- **THEN** `quackui_query_executions_total{outcome="busy"}` increases by 1 and no duration is observed

### Requirement: Cache metrics
The API SHALL expose `quackui_query_cache_requests_total{result}` with `result` `hit` or `miss` for every result-cache lookup, `quackui_query_cache_writes_total`, `quackui_query_cache_evictions_total{reason}` with `reason` `expired` or `trimmed`, and gauges `quackui_query_cache_entries` and `quackui_query_cache_bytes` for the stored cache (including expired rows not yet purged). Batched report queries bypass the cache and SHALL NOT count as lookups.

#### Scenario: Hit and miss
- **WHEN** the same query runs twice with caching on
- **THEN** the first lookup counts a `miss` and a write, and the second counts a `hit`

#### Scenario: Refresh bypasses lookup
- **WHEN** a query runs with the cache refreshed
- **THEN** no lookup is counted

### Requirement: Report run metrics
The API SHALL expose `quackui_report_runs_total{trigger,status}` (counter) for every run that reaches a final state, and `quackui_report_run_duration_seconds{trigger,status}` (histogram) for those that started, with `trigger` `manual` or `schedule` and `status` `succeeded`, `partial`, `failed`, `cancelled` or `skipped`, and a gauge `quackui_report_runs_active{status}` for runs currently `queued` or `running`.

#### Scenario: Run finishes
- **WHEN** a manual run finishes successfully
- **THEN** `quackui_report_runs_total{trigger="manual",status="succeeded"}` increases by 1

#### Scenario: Queued run cancelled
- **WHEN** a queued run is cancelled before it starts
- **THEN** `quackui_report_runs_total{status="cancelled"}` increases by 1 for its trigger

#### Scenario: Interrupted by a restart
- **WHEN** the API marks runs left running by a previous process as failed
- **THEN** each counts once under `status="failed"`

#### Scenario: Skipped turn
- **WHEN** a schedule turn is skipped
- **THEN** `quackui_report_runs_total{trigger="schedule",status="skipped"}` increases by 1

#### Scenario: Queued runs visible
- **WHEN** runs are waiting to start
- **THEN** `quackui_report_runs_active{status="queued"}` reports how many are waiting

### Requirement: Delivery metrics
The API SHALL expose `quackui_delivery_attempts_total{type,outcome}` once per recorded attempt outcome, with `type` `email`, `slack` or `webhook` and `outcome` `delivered`, `retry`, `failed` or `cancelled`, and a gauge `quackui_deliveries_pending` for deliveries not yet finished. Attempts ended by an interruption and reconciled later SHALL count as `retry` or `failed`.

#### Scenario: Failed attempt that will retry
- **WHEN** a webhook delivery attempt fails with a temporary error and is rescheduled
- **THEN** `quackui_delivery_attempts_total{type="webhook",outcome="retry"}` increases by 1

#### Scenario: Delivered
- **WHEN** an email delivery is sent
- **THEN** `quackui_delivery_attempts_total{type="email",outcome="delivered"}` increases by 1

### Requirement: Scrape survives a database outage
Gauges read from the database SHALL be omitted when the database cannot answer within a short timeout, and at most one such read SHALL be in flight at a time; the scrape SHALL still succeed with every in-process metric and SHALL report `quackui_metrics_database_up` as 0 (1 when the reads succeed).

#### Scenario: Database unreachable
- **WHEN** Postgres is unreachable during a scrape
- **THEN** the endpoint answers 200 with the HTTP and process metrics and `quackui_metrics_database_up 0`

#### Scenario: Repeated scrapes during a stall
- **WHEN** several scrapes arrive while a database read is still pending
- **THEN** they do not start additional database reads
