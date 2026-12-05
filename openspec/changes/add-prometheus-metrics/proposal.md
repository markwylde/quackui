# Proposal

## Why

Operators have nothing to monitor or alert on: no request rates or latencies, no view of slow or failing queries, cache effectiveness, stuck report runs or failing deliveries. A Prometheus endpoint is the standard way self-hosters wire an app into their existing monitoring.

## What Changes

- The API serves `GET /metrics` in the Prometheus text exposition format.
- The endpoint is internal by default: it is outside `/api/*`, so the web service (the only published port) never proxies it. Setting `QUACKUI_METRICS_TOKEN` additionally requires `Authorization: Bearer <token>`. `QUACKUI_METRICS=false` turns it off.
- Metrics cover HTTP requests, query execution, the query result cache, report runs and deliveries, plus basic process metrics.
- Every label has a small, fixed set of values: route patterns (never raw paths), methods, status codes and outcome names. No user, report, model, destination or source identifiers, emails, SQL or error text appear in metrics.

## Capabilities

### New Capabilities
- `metrics`: the Prometheus metrics endpoint, its access rules, the metric families it exposes and the label rules they follow.

### Modified Capabilities

None. The `deployment` requirement "Single public entry point" already limits the proxy to `/api/*`; the `metrics` spec states that `/metrics` stays behind it.

## Impact

- `apps/api`: new metrics registry and `/metrics` route; instrumentation in the route table, `QueryService`, `RunService`, `ScheduleService` and `DeliveryService`; two new config variables.
- `docker-compose.yml`, `.env.example` and the README (new Monitoring section): the new variables and how to scrape the API on the compose network.
- No database migration, no new dependency (a small in-repo registry instead of `prom-client`), no web or shared-contract change.
