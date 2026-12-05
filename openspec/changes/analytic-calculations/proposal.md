# Proposal

## Why

Common comparisons (running totals, rankings, shares of a total, previous period and year on year) can't be expressed with the current formulas: every measure calculation is evaluated within one group, so it can never see the other rows of the result (issue #48).

## What Changes

- Add five analytic functions to the formula language, usable in measure calculations (model and report):
  - `running_total(value, [Along])`: cumulative sum along a dimension.
  - `rank(value)` / `rank(value, [Within])`: competition rank, highest first.
  - `percent_of_total(value)` / `percent_of_total(value, [Within])`: share of the total, as a fraction.
  - `previous(value, [Along])`: the value on the previous row along a dimension (previous period).
  - `year_ago(value, [Along])`: the value one year earlier along a date or year-number dimension (year on year).
- They compose with ordinary formula operators, so growth is `[Net amount] / year_ago([Net amount], [Order month]) - 1`.
- They are computed by the query engine over the query's own result: after measure filters, before top N, within each section, and at each total's own grain. A function whose dimension isn't in the query gives empty values.
- Analytic calculations can't be used as measure filters, in dimension calculations, nested in each other, or in detail (drill-through) queries.
- The calculation editor offers the new functions; the builder says when a block lacks the dimension a function needs.

## Capabilities

### New Capabilities
- `analytic-calculations`: formula functions that compute a value from other rows of a query's result (running total, rank, percent of total, previous, year ago) and how they behave with filters, sorting, top N, sections and totals.

### Modified Capabilities
- `calculated-fields`: the formula language lists the analytic functions, and measure calculations may contain them.

## Impact

- `packages/formula`: parse/check analytic function calls (argument rules, measure-only, no nesting), new `Expr` node.
- `packages/query`: plan and render an analytic layer of window functions over the merged result; refuse analytic fields in measure filters and detail queries.
- `packages/report`: block feedback when the function's dimension isn't among the block's dimensions.
- `apps/web`: calculation editor function list and report help text.
- No database migration and no API shape change: calculations are already carried in the query spec.
