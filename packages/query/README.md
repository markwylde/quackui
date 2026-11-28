# @quackui/query

Turns a model definition plus a query spec into one DuckDB SQL statement. Pure and browser-safe:
execution, caching and limits live in `apps/api/src/query/`.

```ts
compile(definition, catalogs, spec, { maxRows, asOf }); // → { compiled, spec, resolvedPeriods } | { problems }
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
5. **Render** (`sql.ts`):
   - `p<i>` CTE per pass: `FROM root t0 LEFT JOIN … GROUP BY` the requested dimensions, with the
     dimension filters in `WHERE`.
   - Latest-period passes compute `max(date) OVER (PARTITION BY dimensions)` and aggregate only the
     rows at that date (`FILTER (WHERE …)`), so groups whose dates are all unknown still appear.
   - Several passes merge through `k` = `UNION` of their dimension tuples, `LEFT JOIN`ed to each
     pass with `IS NOT DISTINCT FROM`; without dimensions the one-row passes are cross-joined.
   - The outer query projects `c0..` in the requested order, applies measure filters, sorts
     (`NULLS LAST`, remaining dimensions as tie-breakers) and limits to the effective limit + 1.

Identifiers are always quoted; labels never appear in SQL; values are `$n` parameters.

Bump `ENGINE_VERSION` in `src/index.ts` whenever generated SQL or result semantics change, so
cached results from the old engine are not reused.

## Tests

`test/samples.test.ts` checks results against hand-written SQL on the small samples;
`test/edge.test.ts` covers orphan keys, sparse multi-fact merges, snowflake and composite joins,
snapshots with unknown dates, timestamps and null semantics on a purpose-built database;
`test/periods.test.ts` covers period validation and rewriting.

```sh
scripts/bun.sh test --cwd packages/query
```
