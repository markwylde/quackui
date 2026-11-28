# Design

## Context

`packages/query` plans a spec into per-fact passes over join trees (`plan.ts`), and `detailRoot` picks the starting table for dimension-only queries. `QueryService` (`apps/api/src/query/service.ts`) is the only executor: `run`, `runBatch`, `preview` and `prepare` (used by runs). Fact rows with unmatched keys survive left joins. Cache keys ignore the caller. After `add-folders-and-permissions`, service entry points receive the acting user.

## Goals / Non-Goals

**Goals:**
- Filtering that cannot be forgotten: no compile path without a row filter argument.
- Predictable semantics through allow-lists only.

**Non-Goals:**
- Column-level security or masking.
- Rules driven by user attributes, SQL expressions, exclusions or ranges.
- Isolation from admins or from anyone with access to the DuckDB files.
- Preventing inference from aggregates over permitted rows.

## Decisions

**D1. Rules live outside model versions** (`model_row_security(model_id, enabled, open_tables)`, `model_row_rules(model_id, group_id, unrestricted, conditions)`). Security then applies to every version at once. Putting rules in the definition would expose them to everyone who can read the model.

**D2. Allow-lists only.** Operators such as `ne` keep empty values under existing filter semantics, which would leak unmatched rows. Other rule kinds can be added later.

**D3. The row filter is a required compiler input:** `unrestricted | none | anyOf(allOf(condition))`. It is separate from the query spec, so a client cannot express or alter it, and TypeScript requires every `compile` caller to pass it. Rule dimensions resolve only against the model definition's physical `dimensions`, never against anything a query spec or report supplies; later changes that add computed or ad hoc fields must not feed them into this lookup. `none` needs no reachability check. A false predicate inside each pass is not enough for it: an aggregate without grouping still returns one row (a count of 0, a null sum). The compiler therefore also applies a false predicate to the outer query, so run and preview both give zero rows. Validation still happens first, so an invalid spec is still `invalid_query`.

**D4. One predicate per pass, before aggregation.** The union becomes a parameterised `(A AND B) OR (C)` predicate. The joins for all rule dimensions are added to each pass, including latest-date passes before the latest date is chosen. Joins are many-to-one under existing join safety, so rows are not duplicated. If any rule dimension is unreachable from a pass root, refuse. Dropping the unreachable branch would only narrow results, but silently and differently per fact. `row_security_unreachable` and `row_security_invalid` are added to `blockQueryError` and `QueryBatchOutcomeSchema`; today any code other than `invalid_query` and `query_too_large` aborts the whole batch.

**D5. Dimension-only queries** pass the rule tables to `detailRoot` as additional targets, so it picks a root connecting requested, filtered and rule dimensions. The result then means "values on rows you may see". With several candidate roots the existing ordering decides, so a value connected only through another fact can be missing; this errs towards showing less. If no such root exists, an unfiltered answer is allowed only when the plan that would run is entirely open: check every physical table in it, meaning the root, every joined table including intermediates, and every table reached by any field or expanded dependency. Checking only requested and filtered tables is not enough, because `detailRoot` can start from or pass through other tables. Anything a later change adds to a plan (such as a partition field or a calculation's references) goes into the same table set and into reachability. Only dimension-role tables can be open. The derived distinct-count fallback in `plan.ts` changes in two ways: its targets include the rule tables, and it also triggers when a rule table, not only a grouping table, is unreachable from the measure's table.

**D6. Canonical filter.** Sort and deduplicate values, conditions and rules, and include each dimension's table, column and kind. Unrestricted has one form whatever its cause. The JSON enters the cache key. Bump `ENGINE_VERSION`.

**D7. One access interface.** `apps/api/src/access/` exposes the only functions other code uses for this:
- `rowAccess(userId, modelId, version?) → { restricted, scope, filter, accessKey }`. `restricted` is true exactly when row security is enabled on the model, however many rules it has. `scope` is `unrestricted`, `limited` or `none` for that user.
- `canViewRunData(user, run)`: report view, model use, and either admin or `rowAccess(user, run.modelId).accessKey === report_runs.access_key`, computed for the model's current version.

`accessKey` is a hash of canonical JSON of the model id, the effective filter (D6), `model_row_security.policy_revision`, and the security identity of the model version: source bindings (alias to source id), non-ignored tables with roles, all joins, and rule dimension bindings. Data and catalog statistics are excluded. While `policy_revision` is 0 (security never changed) the key is a constant, so ordinary model edits never hide history on unsecured models. Turning security off keeps the revision and identity in the key. A run stores `access_key` when execution starts, from the same snapshot as its filter and model version. A run with a null key that never executed a query holds no protected data. A run with a null key that did execute one (recorded before this change) matches only while the model's revision is 0. Any error computing a key denies.

This is equality, not containment: a user whose rows are a superset still cannot read a narrower run. Comparing the filter alone was rejected because a changed join can change which rows an identical filter selects. The admin bypass belongs to `canViewRunData` only; a feature that pushes data to recipients sets its own recipient rule from `rowAccess` and the stored key.

Run list errors, run detail (including the detail returned after start and cancel, which today takes no caller) and results all pass the acting user through the check. Without it a response keeps only id, report, status, `errorCode`, trigger, requester, schedule name, times, cancel state and answers; `errorCode` stays a fixed code with no data in it. Later changes gate alert state, delivery history, export, send and browser commands on the same function.

**D8. One filter per run and batch.** Resolve it with `load`, so all parts agree. A change during a batch applies from the next request. Runs execute as `report_runs.run_as`.

**D9. Rule validity.** On model save, compare each rule dimension's table, column and kind with the new version. The save request may carry `confirmRowRules: [dimensionId]` for a changed binding, which also bumps the policy revision. At query time a missing or mismatched dimension refuses limited users with `row_security_invalid`. Changed joins need no save check, because unreachable facts are refused and the access key changes.

**D10. Source statistics** of every table used by the current version of any secured model are removed from non-admin API responses, not just hidden in the UI. `CatalogTableSchema.rowCount` is required today, so the wire schema of the source detail response makes it optional while `packages/catalog` keeps it required; the web renders its absence. Model detail and query results carry the caller's `scope` as `rowScope`, so the UI can tell "limited", "none available" and an ordinary empty result apart.

**D11. Overlap.** Tables are compared by (source id, schema, table) over non-ignored tables of current versions. An unsecured model counts when any group has use of it. `model_overlap_acks(secured_model_id, other_model_id, source_id, schema_name, table_name, by_user, at)` records acknowledgements per table. Enabling security, granting use and saving a model take one advisory lock, compute unacknowledged overlaps, and either refuse with the list or store the acknowledgement sent as `acknowledgeOverlap`. Sharing policies between models was rejected because rules name model dimensions, which do not transfer. Identity is by registered source, so the same data copied or registered as another file is not detected.

## Risks / Trade-offs

- [A new data path skips filtering] → D3's required argument, plus a sentinel-row test over every data-returning route.
- [The same data in another file or source is not recognised as overlapping] → Documented limit; admins control which sources and models non-admins can use.
- [Report text, filter values, prompt defaults or run answers mention restricted values] → Those are authored text, not query results; document that report viewers see them.
- [Large OR lists slow queries] → The condition and value bounds; parameters are bound as for `in`.
- [Any policy or join change on a secured model hides its run history from non-admins] → Intended fail-closed behaviour; the enable and save confirmations say so, and users can run again.
- [Open tables leak reference values] → Off by default, per table, admin only.

## Migration Plan

The migration adds the security tables (`policy_revision` starting at 0), overlap acknowledgements and a nullable `report_runs.access_key`. Row security is off for every model, so behaviour is unchanged until enabled. Rolling back the application would expose secured data, so remove model use grants for restricted groups before any rollback.
