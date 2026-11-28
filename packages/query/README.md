# @quackui/query

Turns a model definition plus a query spec into one DuckDB SQL statement. Pure and browser-safe:
execution, caching and limits live in `apps/api/src/query/`.

```ts
compile(definition, catalogs, spec, { maxRows, asOf, rowFilter });
// → { compiled, spec, resolvedPeriods } | { problems } | { refusal }
```

## Steps

1. **Normalise** (`spec.ts`): sort and de-duplicate `in` values, then sort filters, and fix the
   effective limit. Equivalent specs normalise identically (this is the cache key input).
2. **Resolve** (`spec.ts`): look up every id; check kinds, operator arity, sort and measure-filter
   fields. A measure's kind is `number`, except `min`/`max`, which take the column's kind.
   Problems name the item (`itemId`) so the UI can point at it.
3. **Periods** (`plan.ts`): each validated `in_period` filter (date dimensions only; one token
   such as `last:30:day`, `previous:month` or `range:2026-01-01:2026-03-31`, parsed by
   `@quackui/shared/periods`) becomes `between` on the dates it means. "Today" is the date at
   `asOf` (default: now) in `spec.timeZone` (default UTC); the zone only picks the date, and
   timestamps still match by their UTC day. The rewritten spec is returned as `spec`, so the SQL
   and the cache key follow the dates, and `resolvedPeriods` says what each period became. The
   API attaches `resolvedPeriods` to every response from the current request and never caches it;
   a batch or a run passes one `asOf` to all its queries.
4. **Plan** (`plan.ts`): group measures into passes, one per fact table, plus one per
   (fact, date) for semi-additive measures whose date isn't requested. Walk each pass's join tree
   (a BFS over many-to-one joins) to the tables holding the requested dimensions, filtered
   dimensions and the hidden date. Unreachable → `incompatible`. A dimensions-only query uses the
   one table holding everything, else the nearest table reaching it all (dimension tables first).
5. **Row filter** (`rowfilter.ts`, `plan.ts`): `rowFilter` is a required input, separate from the
   spec, so no request can express or widen it: `unrestricted`, `none`, or `anyOf` rules (each an
   AND of allow-list conditions on model dimensions) plus the model's open reference tables.
   `canonicalRowFilter` sorts and de-duplicates it, keeping each condition's table, column and
   kind; the API puts the canonical JSON in the cache key. Rule dimensions resolve only against
   the definition's own dimensions; a missing one, or one whose table, column or kind no longer
   matches the rule, refuses with `row_security_invalid`. Validation comes first, so a bad spec is
   still a problem. For `anyOf`:
   - every pass joins the rule tables too, and is refused with `row_security_unreachable` when
     its root can't reach one. Dropping just the unreachable rule would silently narrow results;
   - the derived distinct-count fallback also targets the rule tables, and also triggers when
     only a rule table is out of reach;
   - a dimensions-only query starts from a root that connects the requested, filtered and rule
     tables, so it lists values on rows the caller may see. With no such root it is answered
     unfiltered only when every table the plan would read (root, intermediates and targets) is
     an open, dimension-role table; otherwise it is refused.
     `none` needs no reachability: each pass and the outer query get `FALSE`, so even an ungrouped
     aggregate returns zero rows.
6. **Calculations** (`spec.ts`, `@quackui/formula`): the model's calculations, plus up to 30
   report calculations carried in `spec.calculations` (sorted into the normalised spec, so the
   cache key follows every formula). Ids are checked (`rc:`, unique, never a model item), then
   each used calculation is expanded and type checked; any problem is `invalid_query` naming it.
   - A dimension calculation becomes a query dimension at its base table whose expression
     replaces the column in `SELECT`, `GROUP BY` and `WHERE`; planning targets every table its
     formula reads, so compatibility and row-filter reachability cover them all.
     `<calc>~<aggregation>` aggregates that expression at the base table.
   - A measure calculation's aggregates become hidden pass measures (shared with an identical
     requested one; at most 100 per query) planned like any other, so per-fact passes,
     semi-additive latest dates, the row filter and totals keep their rules. The outer query
     evaluates the formula over the `m` columns, then measure filters, sort and limit apply.
   - Numbers are `DOUBLE`, `x / y` is `x / nullif(y, 0)`, non-finite results are empty, and every
     literal is a parameter. Row-filter dimensions resolve only from `def.dimensions`.
7. **Render** (`sql.ts`):
   - `p<i>` CTE per pass: `FROM root t0 LEFT JOIN … GROUP BY` the requested dimensions, with the
     dimension filters and the row predicate `((a IN …) AND (b IN …)) OR (…)` in `WHERE`, so it
     applies before aggregation and before a latest date is chosen. `IN` never matches empty
     values.
   - Latest-period passes compute `max(date) OVER (PARTITION BY dimensions)` and aggregate only the
     rows at that date (`FILTER (WHERE …)`), so groups whose dates are all unknown still appear.
   - Several passes merge through `k` = `UNION` of their dimension tuples, `LEFT JOIN`ed to each
     pass with `IS NOT DISTINCT FROM`; without dimensions the one-row passes are cross-joined.
   - The outer query projects `c0..` in the requested order, applies measure filters, sorts
     (`NULLS LAST`, remaining dimensions as tie-breakers) and limits to the effective limit + 1.

8. **Partition** (`spec.ts`, `sql.ts`): `spec.partition` names one dimension to break the result
   by (a sectioned report tab). It is added to the normalised `dimensions` (first, unless already
   requested), so resolution, planning, the semi-additive rules and row security treat it as any
   requested dimension. Rows are ordered by it first. `limit` becomes a per-partition limit
   (`row_number()` after the measure filters) and the read limit is the server row cap, so
   `truncated` always means the cap. A trailing `cut` column marks the rows of partitions the limit
   shortened; `QueryService` strips it and returns their values as `limitedPartitions`. When the
   partition is the only dimension, counts of a fact without rows for a value are 0, as in the
   ungrouped query each value stands for.

Identifiers are always quoted; labels never appear in SQL; values are `$n` parameters.

Bump `ENGINE_VERSION` in `src/index.ts` whenever generated SQL or result semantics change, so
cached results from the old engine are not reused.

## Tests

`test/samples.test.ts` checks results against hand-written SQL on the small samples;
`test/edge.test.ts` covers orphan keys, sparse multi-fact merges, snowflake and composite joins,
snapshots with unknown dates, timestamps and null semantics on a purpose-built database;
`test/periods.test.ts` covers period validation and rewriting; `test/calculations.test.ts`
covers calculations against hand-written SQL, function semantics, limits and row security; `test/rowfilter.test.ts` covers row
filters: canonical form, unions, multi-fact, snowflake, totals, latest values, refusals, `none`,
the distinct-count fallback, dimension-only queries and open tables.

```sh
scripts/bun.sh test --cwd packages/query
```
