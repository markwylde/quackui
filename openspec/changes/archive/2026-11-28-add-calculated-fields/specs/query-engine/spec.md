# Spec Delta

## ADDED Requirements

### Requirement: Calculations in queries
A query SHALL accept model calculations by id and MAY carry up to 30 report calculation definitions, usable as its dimensions, measures, filters and sort. Query, batch and SQL preview SHALL apply the same checks. An invalid calculation SHALL give 400 `invalid_query` naming it, and nothing SHALL run. Literal values SHALL be bound as parameters.

#### Scenario: Viewer sends a formula
- **WHEN** a signed-in viewer submits a query whose calculation names a column no model field exposes
- **THEN** the API answers 400 `invalid_query` and nothing runs

### Requirement: Calculations keep aggregation rules
Every aggregate inside a measure calculation SHALL be computed exactly as the same measure queried on its own at the same grain and filters, including per-fact passes and semi-additive latest-date handling, and the formula SHALL be applied to those results. Totals SHALL be computed the same way at the coarser grain. Measure filters and sorts SHALL use the calculated result.

#### Scenario: Ratio across two facts
- **WHEN** `[Returned quantity] / [Quantity]` is queried by category
- **THEN** each value equals the two separately queried measures divided, with no double counting

#### Scenario: Ratio total
- **WHEN** a crosstab totals margin % across years
- **THEN** the total is total margin divided by total net amount, not a sum or mean of the yearly percentages

### Requirement: Calculations respect source row restrictions
A calculation SHALL only read data through the same scans, joins and filters as a query of the fields it references. Row-level security, including reachability and open-table rules, SHALL cover every table read, including through dependencies and unreturned aggregates. Rules SHALL resolve only against physical model dimensions. A caller allowed no rows SHALL get none.

#### Scenario: Filtered ratio
- **WHEN** a ratio calculation is queried with a Country filter
- **THEN** both its numerator and its denominator include only that country's rows

#### Scenario: No rows allowed
- **WHEN** a caller allowed no rows queries only `coalesce([Net amount], 0)`
- **THEN** the result has no rows

#### Scenario: Hidden dependency
- **WHEN** a limited user's calculation reads a table that can't reach a rule dimension and isn't open
- **THEN** the query is refused as it would be for that table's fields

### Requirement: Calculation compatibility
A calculation SHALL be compatible with a dimension only when every aggregate or base table it depends on is compatible with that dimension. An incompatible request SHALL name the calculation and the field it cannot reach.

#### Scenario: One side cannot reach
- **WHEN** a ratio's denominator comes from a fact with no join to Promotion and the query groups by Promotion
- **THEN** it is refused as incompatible, naming the calculation and Promotion

### Requirement: Calculations in the cache key
The result cache key SHALL reflect the full definition of every calculation a query uses, including those it depends on.

#### Scenario: Formula edited
- **WHEN** an editor changes a report calculation but keeps its id and label
- **THEN** the next query does not return the old cached result
