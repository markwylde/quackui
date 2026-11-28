# @quackui/report

Pure, browser-safe report logic shared by the API (validation on save, and scheduled runs) and the
web app (builder and viewer). It never runs SQL: it turns blocks into `QuerySpec`s for the query
engine and shapes the results.

```ts
validateReport(definition, model); // → ReportProblem[]
blockQueries(block, report, model, { answers, drill }); // → ready {specs} | incomplete | waiting | invalid
pivot(crosstab, { main, rowTotals, colTotals, grand }); // → Grid
chartData(chart, result); // → ChartData
dropOn(block, { kind: "data" }, field, label); // → { ok, block, zone } | { ok: false, message }
turnInto(block, { type: "chart", chart: "column" }, fields); // → { block, dropped }
reduce(definition, action); // the builder's edits, returning the same object for no-ops
```

## Modules

- **`fields.ts`**: a field index over the model, each block type's drop zones and the role each
  accepts, and `readiness` (what a block still needs before it can run).
- **`validate.ts`**: `validateReport` checks ids, fields and roles, filters (operator and values
  by kind), prompts (allowed operators), sorts and the chart rules (pie: one measure, no series;
  a series: one measure, no top N). Incomplete blocks are valid. `validateAnswer` checks a
  viewer's prompt answer.
- **`queries.ts`**: report filters are resolved per prompt (answer, else non-empty default, else
  none; a required prompt without either makes blocks `waiting`). Block filters are added, drill
  filters applied, and default sorts filled in (chart: category ascending, pie: value descending;
  crosstab: rows then columns). A crosstab becomes up to four specs: the cells, row totals and
  column totals (when it has columns) and the grand total. Totals specs have no sort or limit.
- **`drill.ts`**: drill state is the hierarchy, the starting level and the steps taken. Drilling
  a value adds an `eq` filter for it and for the row's values of the hierarchy's other levels, and
  swaps the level for the next one. Only the current level of a block is drillable, never a null.
- **`pivot.ts`**: lays the cell rows out as a grid keyed by row and column tuples, capped at 200
  column combinations (reported, not silent), with totals read from the totals results.
- **`layout.ts`**: page geometry. Free-form rectangles are pixels on a 1120px page (8px snap);
  grid rectangles are cells on 12 columns of 40px rows. `toGrid`/`toFree` convert both ways (grid
  overlaps are removed by `compact`, which moves later blocks down in reading order), `clampRect`
  keeps blocks on the page, `placeNew` positions new blocks, `guides` snaps edges and centres to
  other blocks, and `layoutProblems` reports `layout_bounds` for `validateReport`. Legacy
  `width`-based definitions are laid out by `normalizeDefinition` in `@quackui/shared`.
- **`edit.ts`**: pure edits. `refuseDrop` says why a field can't go in a zone (role, duplicates,
  the 20-field limit, pie and series rules); `dropOn` resolves a drop on a block's field bar or its
  data (tables append, charts fill the axis then the legend, crosstabs take measures as values and
  dimensions as rows); `reduce` applies builder actions (place, layout, duplicate, front/back,
  layout mode) with the 20-block limit and grid compaction.
- **`turn.ts`**: `turnInto` converts between table, crosstab and chart types, keeping the fields,
  filters, sorts and top N the new type allows and listing what was left out.
- **`conditional.ts`**: conditional formatting. `cellFormatter` maps a value and its kind to a tone or
  scale step (never a colour); `tableFormatter` and `crosstabFormatters` apply it to results. Numbers
  compare as exact decimals. `conditional-palette.ts` holds the light and dark colours; the web's
  `conditional.css` is written from it (`conditionalCss()`), and a test keeps them equal.
- **`chart.ts`**: categories and series (capped at 100 and 12), numeric values (numeric strings
  converted, others gaps), negative pie slices dropped and counted, and non-numeric measures named.

## Prepared statistics

Expose one source row per category or day for Boxplot or Candlestick. Use a unique observation
key at that grain, and bind the statistics as numeric dimensions. Grouping may collapse identical
source rows, so enforce the grain in the source. Distinct observations that share a category are
ambiguous and the chart omits them.

For a boxplot over a DuckDB table such as `sales(day, amount)`, materialize the summary first:

```sql
CREATE VIEW daily_boxes AS
SELECT
  day,
  CAST(day AS VARCHAR) AS observation,
  min(amount) AS minimum,
  quantile_cont(amount, 0.25) AS q1,
  median(amount) AS median,
  quantile_cont(amount, 0.75) AS q3,
  max(amount) AS maximum
FROM sales
GROUP BY day;
```

For candlesticks, include a deterministic tie-breaker when timestamps coincide:

```sql
CREATE VIEW daily_candles AS
SELECT
  CAST(traded_at AS DATE) AS day,
  CAST(CAST(traded_at AS DATE) AS VARCHAR) AS observation,
  first(price ORDER BY traded_at, trade_id) AS opening,
  last(price ORDER BY traded_at, trade_id) AS closing,
  min(price) AS lowest,
  max(price) AS highest
FROM trades
GROUP BY CAST(traded_at AS DATE);
```

## Offline map data

The built-in **World** map is sourced from Natural Earth's 1:110m Admin 0 Countries dataset. Join a
model dimension to its `ADM0_A3` codes, such as `FRA`, `USA`, or `JPN`. Preserve their spelling and
case, and map ISO or internal codes to these keys in a DuckDB view where they differ. The dataset
shows de facto boundaries at a world scale. [Natural Earth dataset](https://www.naturalearthdata.com/downloads/110m-cultural-vectors/110m-admin-0-countries/)

World revision 1 uses Natural Earth v5.1.2. The bundled artifact retains feature geometry,
`ADM0_A3` as `properties.key`, and `NAME_EN` as `properties.label`. The upstream GeoJSON SHA-256 is
`6866c877d39cba9c357620878839b336d569f8c662d3cfab4cb1dbe2d39c977f`. Keep this asset available
while compatible reports or runs reference World revision 1. [Pinned GeoJSON](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_110m_admin_0_countries.geojson) · [Public-domain terms](https://www.naturalearthdata.com/about/terms-of-use/)

An inline map uses a local GeoJSON FeatureCollection of Polygon and MultiPolygon features with
closed rings and a unique, non-empty string or number in the chosen feature property. Each asset
allows up to 128 KiB, 500 features, and 8,000 vertices. Match feature keys to a model dimension.
Groups with missing keys, no matching feature, or multiple result rows for one feature are
diagnosed. The renderer receives geometry and application-generated region identifiers. The asset revision and complete
inline geometry travel with report and run snapshots.

For geographic lines, prepare numeric longitude and latitude dimensions for each endpoint, in
decimal degrees. Longitude runs from −180 to 180 and latitude from −90 to 90. Each query row draws
one line with both endpoints, and may carry a numeric weight from the model. An invalid endpoint
omits the entire line. A geometry-derived point keeps the source row for the data view and typed
drill.

## Historical chart compatibility and rollback

Runs retain the definition, chart configuration, labels, and results captured when the run was
started. Opening the run reads those records. **Run again** uses the current saved report and
validates the original answers against its prompts before queuing it. Older chart versions and
built-in geometry revisions remain available on compatible releases. If a chart version is
unavailable, the run can still show its recorded rows.

Before v1 chart edits, rollback can use the previous release. After v1 edits, roll back to a release
that supports v1 to preserve those edits and open retained runs. To return to a release without v1
support, restore a backup taken before v1 edits. The restore discards changes and runs created after
that backup.

## Tests

`bun test` here: unit tests for validation, query building and shaping, plus an engine test that
runs the generated specs through `@quackui/query` on a generated DuckDB sample to check crosstab
totals (distinct counts, averages, stock) and drill.
