# Spec Delta

## MODIFIED Requirements

### Requirement: Filters
A filter SHALL name a field, an operator (`eq`, `ne`, `in`, `not_in`, `lt`, `lte`, `gt`, `gte`, `between`, `contains`, `starts_with`, `is_null`, `not_null`, `in_period`) and values matching the field's kind; `contains` and `starts_with` apply to text only, `in_period` to date dimensions only. Dimension filters SHALL apply before aggregation in every pass, measure filters to the merged result. `ne` and `not_in` SHALL keep nulls; other comparisons SHALL exclude them. Values SHALL be bound as parameters.

#### Scenario: Dimension filter in every pass
- **WHEN** a query of sales and returns by category is filtered to year 2024
- **THEN** both measures count only 2024 rows

#### Scenario: Negative filter keeps unknowns
- **WHEN** a query filters category `ne` "Toys" and some rows have no category
- **THEN** the null-category group is still returned

#### Scenario: Injection attempt
- **WHEN** a filter value is `'; DROP TABLE sales; --`
- **THEN** it is compared as a literal string and the query returns normally

#### Scenario: Period on a text field
- **WHEN** `in_period` is applied to a text field or given an unknown period
- **THEN** the API answers 400 `invalid_query` naming the field

## ADDED Requirements

### Requirement: Period values
A period SHALL be one of:
- `today` or `yesterday`;
- `this` or `previous` week, month, quarter or year, as the whole calendar period;
- `last` N days, weeks, months, quarters or years, with N from 1 to 1,000;
- week, month, quarter or year to date, from the period's start through today;
- a fixed `range` of two dates in order.

Weeks SHALL start on Monday; quarters and years SHALL be calendar ones. Both end days SHALL be included.

#### Scenario: This and previous month
- **WHEN** today is 2026-03-15
- **THEN** this month is 2026-03-01 to 2026-03-31 and previous month is 2026-02-01 to 2026-02-28

#### Scenario: Week boundary
- **WHEN** today is Sunday 2026-11-29
- **THEN** week to date is 2026-11-23 to 2026-11-29

### Requirement: Rolling periods
`last N days` SHALL be the N days ending today, including today. `last` N weeks, months, quarters or years SHALL be the N complete calendar periods before the current one.

#### Scenario: Last 7 days and last 3 months
- **WHEN** today is 2026-11-28
- **THEN** last 7 days is 2026-11-22 to 2026-11-28, and last 3 months is 2026-08-01 to 2026-10-31

### Requirement: Period resolution
Periods SHALL be resolved when a query executes, from the server's clock in the query's IANA time zone, or UTC when none is given. The zone SHALL only decide which calendar date is today; resolved dates SHALL then match as other date filter values do. All queries of one batch SHALL use one instant and one zone. An unknown zone SHALL be refused with 400.

#### Scenario: Zone decides today
- **WHEN** a `today` query in `Australia/Sydney` runs at 2026-11-28 20:00 UTC
- **THEN** it resolves to 2026-11-29

### Requirement: Resolved periods in results
A result SHALL state, for each period filter, the field, period, time zone and resolved start and end dates. SQL preview SHALL show the dates it would use now. A cached result SHALL only be reused when the resolved dates are the same.

#### Scenario: Day changes
- **WHEN** a cached `today` query is repeated after midnight in its zone
- **THEN** it is not served the previous day's cached result
