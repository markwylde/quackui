# Spec Delta

## MODIFIED Requirements

### Requirement: Formula language
A formula SHALL support:
- number, text, boolean, `null` and `date("YYYY-MM-DD")` literals, and bracketed field references;
- `+ - * /`, comparisons, `and`, `or`, `not` and parentheses;
- `if`, `coalesce`, `nullif`, `is_null`, `abs`, `round`, `floor`, `ceil`;
- `concat`, `upper`, `lower`, `trim`, `length`, `substring`, `contains`, `replace`, `left`, `right`;
- `year`, `quarter`, `month`, `day`, `days_between`, `date_trunc`, `date_add`, `weekday`, `iso_week`, `iso_year`.

#### Scenario: Price band
- **WHEN** a dimension is defined as `if([List price] >= 100, "Premium", "Standard")`
- **THEN** it is accepted as a text dimension

## ADDED Requirements

### Requirement: Date truncation
`date_trunc(unit, date)` SHALL give the first day of the period holding `date`, as a date. `unit` SHALL be a lowercase text literal written in the formula: `"week"` (weeks start on Monday), `"month"`, `"quarter"` or `"year"`. Any other unit, including another spelling or case, `null` or an expression, SHALL be rejected with its position.

#### Scenario: Start of period
- **WHEN** `date_trunc("week", date("2026-03-01"))`, `date_trunc("month", date("2026-03-18"))`, `date_trunc("quarter", date("2026-05-02"))` and `date_trunc("year", date("2026-05-02"))` are evaluated
- **THEN** they give 2026-02-23, 2026-03-01, 2026-04-01 and 2026-01-01

#### Scenario: Week across a year boundary
- **WHEN** `date_trunc("week", date("2027-01-01"))` is evaluated
- **THEN** it gives 2026-12-28

#### Scenario: Empty date
- **WHEN** `date_trunc("month", [Order date])` or `date_add([Order date], 1, "day")` is evaluated on a row with no order date
- **THEN** the value is empty

#### Scenario: Unit not allowed
- **WHEN** a formula is `date_trunc("hour", [Order date])`, `date_trunc("Month", [Order date])`, `date_trunc(null, [Order date])` or `date_trunc([Brand], [Order date])`
- **THEN** it is rejected, listing the allowed units, with the position

### Requirement: Date intervals
`date_add(date, count, unit)` SHALL give `date` moved by `count` units, as a date; a negative count moves back. `unit` SHALL be a lowercase text literal, rejected otherwise like `date_trunc`'s: `"day"`, `"week"`, `"month"`, `"quarter"` or `"year"`. Adding months, quarters or years SHALL keep the day of month, or use the month's last day when that day doesn't exist.

#### Scenario: Month end
- **WHEN** `date_add(date("2026-01-31"), 1, "month")` and `date_add(date("2024-02-29"), -1, "year")` are evaluated
- **THEN** they give 2026-02-28 and 2023-02-28

#### Scenario: Weeks and quarters
- **WHEN** `date_add(date("2026-03-01"), -2, "week")` and `date_add(date("2026-11-30"), 1, "quarter")` are evaluated
- **THEN** they give 2026-02-15 and 2027-02-28

### Requirement: Date interval counts
A `date_add` count SHALL be a whole number from -100,000 to 100,000. A literal count outside this SHALL be rejected with its position; any other count outside it SHALL give an empty value without failing the query.

#### Scenario: Bad count
- **WHEN** a formula is `date_add([Order date], 1.5, "day")`
- **THEN** it is rejected, saying the count must be a whole number, with the position

#### Scenario: Count known only when the query runs
- **WHEN** `date_add(date("2026-01-01"), [Quantity] / 2, "day")` meets a quantity of 3, or `date_add(date("2026-01-01"), [Quantity] * 1000000, "year")` meets a quantity of 1
- **THEN** the value is empty and the query succeeds

### Requirement: Weekday and ISO week
`weekday(date)` SHALL give 1 for Monday through 7 for Sunday. `iso_week(date)` SHALL give the ISO 8601 week number, 1 to 53, and `iso_year(date)` the ISO 8601 year that week belongs to. All three SHALL give numbers.

#### Scenario: Year boundary
- **WHEN** `weekday(date("2026-03-01"))`, `iso_week(date("2027-01-01"))` and `iso_year(date("2027-01-01"))` are evaluated
- **THEN** they give 7, 53 and 2026

### Requirement: Text replace
`replace(text, find, with)` SHALL replace every non-overlapping occurrence of `find`, case-sensitively from the left. An empty-text `find` SHALL leave the text unchanged, and an empty-value `find` or `with` SHALL give an empty value.

#### Scenario: Replace
- **WHEN** `replace("Duck duck", "uck", "ove")`, `replace("Duck", "", "x")` and `replace("Duck", nullif("u", "u"), "x")` are evaluated
- **THEN** they give "Dove dove", "Duck" and an empty value

### Requirement: Text left and right
`left(text, count)` and `right(text, count)` SHALL give the first or last `count` characters, or the whole text when it is shorter. `count` SHALL be a whole number, 0 or more: a literal that isn't SHALL be rejected with its position, and any other such value SHALL give an empty value. A large count, here or in `substring`, SHALL never fail the query.

#### Scenario: Slices
- **WHEN** `left("Duck", 2)`, `right("Duck", 3)` and `right("Duck", 9)` are evaluated
- **THEN** they give "Du", "uck" and "Duck"

#### Scenario: Negative count
- **WHEN** a formula is `left([Brand], -1)`
- **THEN** it is rejected, saying the count must be a whole number, 0 or more, with the position

#### Scenario: Counts known only when the query runs
- **WHEN** `left("Duck", [Quantity] - 5)` meets a quantity of 3, and `right("Duck", [Quantity] * 1e300)` and `substring("Duck", 2, [Quantity] * 1e300)` meet a quantity of 1
- **THEN** they give an empty value, "Duck" and "uck", and the query succeeds
