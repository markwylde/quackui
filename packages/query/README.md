# @quackui/query

Turns a model definition plus a query spec into one DuckDB SQL statement. Pure and browser-safe:
execution, caching and limits live in `apps/api/src/query/`.

```ts
compile(definition, catalogs, spec, { maxRows }); // → { compiled: { sql, params, columns, limit }, spec } | { problems }
```

## Steps

1. **Normalise** (`spec.ts`): sort and de-duplicate `in` values, then sort filters, and fix the
   effective limit. Equivalent specs normalise identically (this is the cache key input).
2. **Resolve** (`spec.ts`): look up every id; check kinds, operator arity, sort and measure-filter
   fields. A measure's kind is `number`, except `min`/`max`, which take the column's kind.
   Problems name the item (`itemId`) so the UI can point at it.
3. **Plan** (`plan.ts`): group measures into passes, one per fact table, plus one per
   (fact, date) for semi-additive measures whose date isn't requested. Walk each pass's join tree
   (a BFS over many-to-one joins) to the tables holding the requested dimensions, filtered
   dimensions and the hidden date. Unreachable → `incompatible`. A dimensions-only query uses the
   one table holding everything, else the nearest table reaching it all (dimension tables first).
4. **Render** (`sql.ts`):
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
snapshots with unknown dates, timestamps and null semantics on a purpose-built database.

```sh
scripts/bun.sh test --cwd packages/query
```
