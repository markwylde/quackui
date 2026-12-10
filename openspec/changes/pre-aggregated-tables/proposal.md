# Proposal: Pre-aggregated tables for slow models

## Why

Reports over large fact tables scan every base row again for the same common summaries (sales by month and store, stock by week and product), and each data change or cache expiry repeats the full scan. Admins need a way to keep summaries of a fact table at a chosen grain and have queries read those instead, without users choosing them and without getting different numbers (issue #66).

## What Changes

- Admins can define **aggregate tables** on a model: one fact table, a grain (a set of the model's physical dimensions reachable from that fact) and the model measures on that fact to keep. Each model can have up to 20.
- The server **builds** an aggregate into its own immutable DuckDB file under a new writable `/aggregates` volume. It stores, per grain group, the parts each measure needs to roll up: sum, non-null count, min, max, and distinct counts at the exact grain. A build records the model signature it was made from and the state of every source it read.
- Aggregates are **refreshed** on demand, and automatically when they are found stale, unless auto refresh is off. A refresh never blocks queries: until a new build is ready the old one is used while it is still fresh, and otherwise the base tables are.
- The query planner **uses an aggregate automatically**, pass by pass, only when the result is equivalent to reading base rows:
  - the build is fresh, meaning same model signature and same source state;
  - every grouping, filter, partition, fold and row-rule dimension of the pass is in the grain;
  - every measure can be rolled up from the stored parts;
  - **distinct counts** are used only when the pass groups by the whole grain;
  - **semi-additive** measures are used only when their date dimension is in the grain, and the latest date is chosen per group from the aggregate exactly as from base rows;
  - **row security** applies to the aggregate's grain columns, so a rule-limited user is served only when every rule dimension is in the grain.
  Otherwise the pass reads base rows as today. Detail queries, dimensions-only queries and dimension aggregations always read base rows.
- Query results list the aggregates they were served from. Aggregate routes are admin-only, and changes to aggregates are audited. Admins see each aggregate's status, last build, row count, size, reduction against the fact table, hits and last use.
- Models whose aggregate would read a Postgres source can't define one: data changes there can't be detected, so freshness can't be proven.
- New admin UI: an **Aggregates** tab on the model screen to add, edit, refresh, enable or disable, and delete aggregates.

## Capabilities

### New Capabilities
- `aggregate-tables`: defining, building, refreshing and administering a model's aggregate tables, and when and how queries are answered from them.

### Modified Capabilities
- `query-engine`: the Aggregations requirement allows an equivalent rollup from a fresh aggregate (results reporting the aggregates used is specified in `aggregate-tables`).
- `deployment`: the API gets a persistent, writable `/aggregates` volume that is prepared at startup like `/uploads`.
- `audit-log`: aggregate definitions, changes, deletes and manual refreshes are recorded.

## Impact

- **Database**: new migration `0029_aggregates.sql` adds `model_aggregates` and `aggregate_builds`.
- **packages/shared**: aggregate definition and API schemas; `aggregates` on query results.
- **packages/query**: aggregate signature, build SQL and eligibility, and pass rendering from an aggregate.
- **apps/api**:
  - aggregate routes (admin, session-only) and audit actions;
  - build worker and pg-boss queue;
  - stale detection after source scans and on queries;
  - purge of superseded build files;
  - attaching aggregate files read-only in the query worker;
  - new config `QUACKUI_AGGREGATES_DIR`, plus build timeout and row cap settings.
- **apps/web**: an Aggregates tab on the model screen.
- **Docker**: an `aggregates` volume in compose, and entrypoint preparation of it.
- **Result cache**: keys are unchanged, because an aggregate's result is equivalent. `ENGINE_VERSION` is bumped because the SQL changes.
