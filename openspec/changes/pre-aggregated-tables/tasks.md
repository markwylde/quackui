# Tasks: Pre-aggregated tables

## 1. Contracts and storage

- [x] 1.1 `packages/shared`: add the aggregate definition schema (label, table, grain, measures, enabled, autoRefresh, limits, no duplicates), the request/response/status/problem shapes, and an optional `aggregates` on `QueryResultSchema`. Add `aggregate.*` to `AUDIT_ACTIONS` and labels to the web `ACTION_LABEL`. Verify: shared unit tests for limits and duplicates; stored run results without `aggregates` still parse; `audit.test.tsx` passes.
- [x] 1.2 Migration `0029_aggregates.sql`: `model_aggregates` (unique label per model ignoring case), `aggregate_builds` (partial unique index on `queued`), `aggregate_trash`. Verify: `scripts/test.sh` migrates cleanly.
- [x] 1.3 Config: `QUACKUI_AGGREGATES_DIR` (default `/aggregates`), `QUACKUI_AGGREGATE_MAX_ROWS` (5,000,000), `QUACKUI_AGGREGATE_TIMEOUT_S` (600). Add them to compose `x-quackui-env`, add the `aggregates:/aggregates` volume, and prepare the directory in the entrypoint like `/uploads`. `main.ts` creates the directory and wires it into deps. Test fixtures use a temp directory. Verify: config tests; `scripts/entrypoint-test.sh` extended to check `/aggregates` is writable by the run user.

## 2. Query package (pure)

- [x] 2.1 `validateAggregate(def, catalogs, sourceKinds, agg)`: fact table, physical reachable grain, measures on the table, semi-additive date in the grain, no Postgres table on any read path. Problems name the items. Verify: one unit test per rule, including a Postgres table joined through.
- [x] 2.2 `aggregateSignature(def, agg)` with `AGGREGATE_FORMAT`. Verify: unit tests show a label edit or an unrelated measure keeps the signature, and a join, column, aggregation or additivity change alters it.
- [x] 2.3 `buildAggregateSql(def, catalogs, agg)`: grain columns `g*` deduplicated by physical column, part columns (D3), integer sums kept exact (summed again as `DECIMAL(38,0)` at rollup), and the layout. Verify: SQL-shape unit test; integration test that it runs on sample data.
- [x] 2.4 Planner eligibility (D4), including `baseMeasureId()` for overrides and the fewest-rows choice. Verify: unit tests for dims and filters outside the grain, rule dims, dim calcs with only dim leaves vs a `row()` leaf, overrides (`~sum`/`~count` on avg derivable, `~max` not), `count_distinct` exact grain incl. masked grain dims, latestOver, detail, dims-only and the row filter `none`.
- [x] 2.5 Render passes from an aggregate (D5): plain, latest-over and fold branches; masked measures; rollup casts; count coalesced to 0; avg with `nullif`; folded re-renders that hold `count_distinct` fall back to base rows. `compile` returns `aggregates`. Bump `ENGINE_VERSION`. Verify: SQL unit tests.

## 3. API

- [x] 3.1 `openSources` and the query worker: attach the used aggregate files `READ_ONLY` with a containment check under the aggregates directory, not on `allowed_paths`; an attach failure gives code `aggregate`, and the service retries once from base rows. Verify: catalog tests for a read-only attach, refusal outside the directory, and a `COPY` into the file refused; a service test for the missing-file fallback.
- [x] 3.2 Build worker (D2): UTC/memory/threads settings, temp file, `LIMIT cap+1`, `fact_rows`, row cap, timeout, `source_changed` check, part types, rename. Publish only if the aggregate is still current, otherwise discard; supersede the previous build. Verify: integration tests for success, row cap, timeout, source changed and edited during a build.
- [x] 3.3 `AggregatesService` (D7):
  - `sourceSnapshot`, candidates, freshness (including CSV settings);
  - `requestBuild`, with coalescing and the no-loop rules, in a transaction with the pg-boss send;
  - an advisory lock per aggregate;
  - `refreshStale` after scans;
  - reconcile, purge with grace and trash (D10);
  - status precedence and details, and hits.
  Register the `aggregates.build`, `aggregates.purge` and `aggregates.reconcile` jobs. Verify: integration tests for staleness after a file change, coalescing, no retry loop after a failure, purge respecting grace, trash on delete, and status precedence.
- [x] 3.4 Admin-only routes (D11), with the model locked for the limit, unique labels, rebuilds requested on signature-changing edits and on re-enable, and audit entries. Delete adds the files to the trash. Verify: route tests for 403 for editors and API tokens, 404s, validation, the 409s, audit entries (a no-op update records nothing), and model delete trashing the files.
- [x] 3.5 Query service: snapshot in `load`; batch and run candidates from the baseline snapshot; builds requested only from run, batch and run paths, never from preview; `aggregates` on results, including cached ones; hits counted only on executed queries. Verify: integration tests for a query using an aggregate, a stale one falling back and requesting a build, preview showing the aggregate without requesting builds, a batch over a source changed before it started reading base rows, and a report run using an aggregate.
- [x] 3.6 Equivalence matrix integration test on the sample models, comparing rows and types with and without aggregates:
  - filters, including `ne`/`not_in` with nulls;
  - rule-limited users, and users allowed no rows;
  - semi-additive measures with and without the date;
  - folds with Other, and partitions with a limit;
  - `~sum`/`~count` overrides on an avg measure;
  - measure and analytic calculations, and two-fact queries;
  - masked columns, and `count_distinct` with a masked grain dimension;
  - an ungrouped count over no rows;
  - a CSV source, including a change to its read settings.
  Verify: `scripts/test.sh` green.

## 4. Web

- [x] 4.1 API client, plus an admin-only ribbon **Aggregates** button and dialog (D12): cards with status, building indicator, reduction, size, last built, hits, last use, error or problems; Refresh, Edit, Enable/Disable and Delete; an add/edit form with reachable grain and measures; inline problems; polling while building. Verify: typecheck; a web unit test of the form's reachable-field filtering.
- [x] 4.2 E2E: define an aggregate on the sample model, wait for ready, run a report, and see it served from the aggregate. Capture screenshots of the dialog list and form in light and dark. Verify: `scripts/e2e.sh` green with the screenshots saved.

## 5. Finish

- [x] 5.1 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `scripts/entrypoint-test.sh` pass.
- [x] 5.2 Docs: README/docs describe aggregates and the new env vars. Verify: docs updated.

## Workflow follow-up

- Archive the change after merge (`/openspec-archive-change`).
