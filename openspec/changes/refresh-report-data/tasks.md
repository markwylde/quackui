# Tasks

## 1. Fresh query batch

- [x] 1.1 Add the shared batch schemas, API client, and viewer-accessible route. Test authentication, origin checks, spec count, expected model version conflicts, and the 8 MiB pre-parse body cap with and without a declared length.
- [x] 1.2 Execute the ordered specs against one loaded model version. Test cache bypass, ordered outcomes and completion time, multiple invalid specs alongside healthy results, per-query size errors, and aggregate overflow with the largest result indexes. Document the aggregate budget in the README.
- [x] 1.3 Check registered source identity and WAL metadata throughout execution. Test a data-only update before refresh, file replacement between queries, and a WAL change while the main file stays stable.
- [x] 1.4 Enforce the 120-second default whole-batch deadline and propagate cancellation through the API and production web proxy. Test a response that outlasts Bun's default idle timeout, a shortened test deadline that expires during a query, public-route disconnects while queued and running, and a mid-batch 503 with `Retry-After`. Verify slots are released and wire and document the shared timeout setting in Docker.

## 2. Live report refresh

- [x] 2.1 Build the batch from the current draft or Reading view and map outcomes back to block query parts. Test an immediate edit-and-refresh before debounce, applied prompts and drill state, skipped incomplete blocks, and a failed crosstab totals query replacing the whole grid with its diagnostic.
- [x] 2.2 Stage and publish outcomes and the timestamp together. Replace the old model-scoped refresh path and its cache-bypass tests. Cover a slow crosstab total, initial previews finishing during refresh, failure recovery during first load, shared-query isolation, and late responses after inputs change or return to their earlier values.
- [x] 2.3 Keep matching block outcomes when a view changes and recover from model-version conflicts. Test drilling away and back, undo, unrelated blocks retaining fresh data, a recently superseded view bypassing older shared data, and a model reload preserving the dirty draft and enabling retry.
- [x] 2.4 Add **Refresh Data** to both Home ribbons and connect the footer and actionable errors. Test the initial and changed-view text, timed status after complete or partial success, no timestamp on all-block failure, and the aggregate-size message. Preserve saved-run metadata and live pagination and truncation feedback. Update the report workflow in the README.
- [x] 2.5 Route `reports.refresh` and result inspection through the same report state. Test that success awaits publication, partial success identifies failed block IDs, unavailable and failed states are named, and inspection agrees with the canvas.

## 3. Integrated verification

- [x] 3.1 Run Docker-backed browser coverage for refreshing a visible multi-block report in Editing and Reading, confirming the single footer status, crosstab totals, unchanged save state, and no new History entry. Run the affected test suites, typecheck, and lint through the repo's Docker scripts.
