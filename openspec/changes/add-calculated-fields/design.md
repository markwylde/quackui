# Design

## Context

The engine (`packages/query`) plans one pass per fact (plus latest-date passes), merges passes in an outer query and binds every value as a parameter. Fields are referred to by string ids everywhere, including `<id>~<aggregation>` refs. Report and model definitions are JSON, so no migration is needed. See proposal.md.

## Goals / Non-Goals

**Goals:** one parser and type checker shared by browser and API; calculations are ordinary field ids to the rest of the app; no new path from user text to SQL.

**Non-Goals:** level-of-detail or context operators, running totals, ranks, percent of total, window functions, cross-block references, user-defined functions, `today()` (non-deterministic results and cache), regular expressions.

## Decisions

### D1. Own parser in `packages/formula`
A small recursive-descent parser to a typed AST, with no dependency and browser-safe. Alternative considered: parsing a SQL subset or using a general expression library. Both make it hard to prove the allowed surface is closed.

### D2. Stored references are ids
Stored text uses `[<fieldId>]`, with `]` doubled inside brackets, and `[<fieldId>~<agg>]` for another aggregation. The editor converts labels to ids on entry and back for display. An ambiguous label is shown as `[Table › Label]`. Model calculation ids must start `mc:` and report ones `rc:`. No calculation id may contain `~`, or equal any model table, dimension, measure, join, hierarchy or calculation id, or another calculation id in the same query. Collisions are refused, never resolved by precedence.

### D3. Where they live
`ModelDefinition.calculations` and `ReportDefinition.calculations`, both optional and defaulting to empty. `FieldIndex` and the engine's `resolve` accept them as dimensions or measures. Model calculations cannot reference report ones. Hierarchy levels stay physical dimensions.

### D4. Compilation
- References are expanded, with cycle checks, into one AST. Limits are enforced during expansion: each referenced calculation's size is computed once and added as references are met, stopping at the first excess, so a doubling chain is never built. A query's calculations together are limited to 1,000 expanded operations.
- A dimension calculation must reference a field and a measure calculation must contain an aggregate. Constant formulas have no base table or pass, so they are refused.
- Dimension calculation: its expression replaces the column expression in a pass's `SELECT`, `GROUP BY` and `WHERE`; the pass joins the base table's tree as needed. Compatibility is that of the base table. Aggregating a numeric one is a dimension aggregation on that expression, based at its base table.
- Measure calculation: each distinct aggregate leaf becomes a hidden measure fed to the existing planner (shared with an identical visible measure). The outer query evaluates the expression over those `m` columns, then applies measure filters, sort and limit.
- Row-level security is already in place. Leaves and base tables go through the same planner and `renderPass`, so the required row filter applies inside every pass. Rule reachability and the open-table exception are checked on every physical table in the final plan, including those reached only through calculation dependencies. Rule dimensions resolve only from physical `def.dimensions`, never from model or request calculations. The `none` filter returns no rows for every calculation query, including aggregate-only ones.
- Division renders as `x / nullif(y, 0)` and numeric results are `DOUBLE`; non-finite results become null. Growth from `concat` is covered by the existing result byte and memory limits.
- A group missing from one pass yields null for that leaf, as for plain measures, so `coalesce` is how to treat it as zero.
- Bump `ENGINE_VERSION`. The normalised spec holds the expanded ASTs, which covers the cache key.

### D5. Query contract
`QuerySpec.calculations?: Calculation[]`. One function in `packages/report` collects the calculations, with dependencies, that a set of field ids needs. Every query builder uses it: `blockQueries`, filter and prompt value lists (viewer, builder, schedule dialog), previews, drill, runs and export. The 50-field limit counts visible fields; hidden leaves are capped at 100 per query.

### D6. Write compatibility
Add `calculations` to `writeFeatures` (introduced by `add-relative-date-filters`), used when a stored or submitted report has report calculations or references a model calculation. Model saves get the same request field and 409 `unsupported_write_features` when the stored or submitted model has calculations.

### D7. Semantics and additivity
Function behaviour is fixed in the spec so SQL rendering and type checks can be tested against it. Text functions use DuckDB's character-based, case-sensitive behaviour. A calculated measure is `non_additive`, so chart roles needing an additive measure (hierarchy leaf weights) refuse it. Aggregating a numeric dimension calculation follows the existing dimension-aggregation rules.

### D8. Export, delivery and alerts
Live export, run export and the PDF renderer payload carry computed values and labels (a field index including report and model calculations) and never re-evaluate formulas. Delivered files follow. An alert may watch a calculated measure with no extra evaluation logic. Calculation labels become file headers, so export's formula guard covers them. Export and alerts are not built yet, so this decision is carried by `export-report-data` (7.1) and `add-scheduled-delivery-and-alerts` (9.1); runs already record calculation labels and values.

## Risks / Trade-offs

- [Expensive formulas] → size limits plus the existing time, memory and row limits.
- [`row([m])` lets anyone with model use group by the per-row values behind a measure, which until now only aggregates showed, including through ad-hoc query calculations] → accepted deliberately and stated in the spec. There is no column-level security; row rules still apply. A future column-level feature must treat `row([m])` as access to `m`.
- [Archive order] → the `browser-commands` delta assumes `add-browser-command-api` is archived first.
