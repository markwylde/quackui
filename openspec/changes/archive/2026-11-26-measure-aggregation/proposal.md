## Why

Report authors expect to drop a measure such as Price onto a report and then choose how to aggregate it. In QuackUI the model fixes each measure's aggregation (Net amount is always Sum), so getting an average, minimum or distinct count means asking an admin to add another measure. Model measures are always a single column with an aggregation, never a formula, so a report can safely aggregate the same column another way.

## What Changes

- A report can choose a measure's aggregation in place: Sum, Average, Min, Max, Count or Count distinct.
  - Each new measure starts with the model's aggregation.
  - Only aggregations that suit the column's type are offered: Sum and Average need a number.
  - A row-count measure has no column and stays Count.
- **Query spec:** a measure can be named with an aggregation, as `<measureId>~<aggregation>`. The bare id still means the model's aggregation, so existing reports and queries are unchanged.
- **Using both forms:** a query can ask for both `net~sum` and `net~avg`. Each counts as a separate field, labelled "Net amount (Avg)".
- **Editor:**
  - Every measure chip opens a menu of aggregations.
  - The properties panel shows an aggregation select beside each measure.
  - The block context menu offers the same choice.
- **Semi-additive measures:** the latest-snapshot rule still applies whatever the aggregation, so the average stock across stores uses each store's latest snapshot.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: the Query spec accepts a measure with an aggregation, and a new Aggregation override requirement covers it.
- `reports`: a new Measure aggregation requirement covers the editor and viewer.

## Impact

- `packages/shared`:
  - The `parseMeasureRef` and `measureRef` helpers, plus an `aggregationsFor(kind)` helper.
  - Labels for each aggregation.
- `packages/query`:
  - Resolving a measure ref into a measure with that aggregation.
  - Validating against the column type.
- `packages/report`: `fieldIndex` resolves refs, and validation names a bad ref.
- **Web:**
  - The measure chip menu, the properties select and the context menu.
  - Tree drops keep the model default.
- No database migration. Report definitions already store field ids as strings.
