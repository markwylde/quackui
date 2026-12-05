# calculated-fields Specification

## Purpose

Let authors derive new dimensions and measures from model fields with a safe, typed formula language that never exposes SQL.

## Requirements

### Requirement: Calculation definition
A calculation SHALL have a stable id, a label, a role (`dimension` or `measure`), a formula and an optional description and display folder. Its result type (`number`, `text`, `date` or `boolean`) SHALL be derived from the formula. Formulas SHALL keep references by field id, so relabelling a field does not break them, and editors SHALL show current labels.

#### Scenario: Referenced field renamed
- **WHEN** a calculation uses Net amount and an admin relabels it "Revenue"
- **THEN** the formula shows `[Revenue]` and returns the same values

### Requirement: Formula language
A formula SHALL support:
- number, text, boolean, `null` and `date("YYYY-MM-DD")` literals, and bracketed field references;
- `+ - * /`, comparisons, `and`, `or`, `not` and parentheses;
- `if`, `coalesce`, `nullif`, `is_null`, `abs`, `round`, `floor`, `ceil`;
- `concat`, `upper`, `lower`, `trim`, `length`, `substring`, `contains`, `replace`, `left`, `right`;
- `year`, `quarter`, `month`, `day`, `days_between`, `date_trunc`, `date_add`, `weekday`, `iso_week`, `iso_year`;
- in measure calculations, the analytic functions `running_total`, `rank`, `percent_of_total`, `previous` and `year_ago`.

#### Scenario: Price band
- **WHEN** a dimension is defined as `if([List price] >= 100, "Premium", "Standard")`
- **THEN** it is accepted as a text dimension

#### Scenario: Share of total
- **WHEN** a measure is defined as `percent_of_total([Net amount])`
- **THEN** it is accepted as a number measure

### Requirement: Text and number functions
Text functions SHALL count characters and be case-sensitive. `substring(text, start, length?)` SHALL count `start` from 1, require whole numbers with `start` at least 1 and `length` at least 0, and give empty text past the end. `contains(text, part)` SHALL be true when `part` occurs in `text`. `round(x, digits?)` SHALL round halves away from zero, with `digits` a literal from -10 to 10, default 0.

#### Scenario: Substring and rounding
- **WHEN** `substring("Duck", 2, 2)` and `round(-2.5)` are evaluated
- **THEN** they give "uc" and -3

### Requirement: Date and joining functions
`days_between(start, end)` SHALL give calendar days from `start` to `end`, negative when `end` is earlier, using UTC days for timestamps. `year`, `quarter` (1 to 4), `month` and `day` SHALL give numbers. `date(...)` SHALL reject a date that doesn't exist. `concat` SHALL give empty text, not an empty value, when every part is empty.

#### Scenario: Day order and bad date
- **WHEN** `days_between(date("2026-03-01"), date("2026-02-27"))` and `date("2026-02-30")` are used
- **THEN** the first gives -2 and the second is rejected

### Requirement: Calculation identity
Model calculation ids SHALL start `mc:` and report ones `rc:`. An id SHALL NOT contain `~` or equal any model table, field, join, hierarchy or calculation id, or another calculation id in the same report or query. A save or query breaking this SHALL be rejected; a calculation SHALL never replace a model item.

#### Scenario: Shadowing a field
- **WHEN** a query carries a calculation whose id is the model's Country dimension
- **THEN** it is refused with `invalid_query` and nothing runs

### Requirement: Row values behind measures
`row([measure])` SHALL be available to anyone who may use the model, in saved and query calculations, so the column values behind a model measure can be grouped and filtered row by row. Row-level security SHALL still apply.

#### Scenario: Limited user
- **WHEN** a user limited to the UK groups by `row([Net amount])`
- **THEN** only values from UK rows are returned

### Requirement: Formulas are never SQL
Only the language's own constructs SHALL be accepted. Anything else, including unknown functions, subqueries and statement text, SHALL be rejected with the position and reason. Text inside a literal SHALL only ever be treated as a value.

#### Scenario: SQL in a formula
- **WHEN** a formula is `(SELECT password FROM users)` or `read_csv("/etc/passwd")`
- **THEN** it is rejected and nothing runs

#### Scenario: Quotes in a literal
- **WHEN** a literal contains `'; DROP TABLE sales; --`
- **THEN** it is returned or compared as that text

### Requirement: Types and empty values
Formulas SHALL be type checked without implicit conversion; `concat` alone SHALL accept any type. An operation or function on an empty value SHALL give an empty value, except `coalesce`, `is_null`, `if` (an empty condition takes the else branch), `concat` (empty parts are skipped), and `and`/`or`, which follow three-valued logic. Division by zero SHALL give an empty value.

#### Scenario: Type mismatch
- **WHEN** a formula is `[Brand] + 1`
- **THEN** it is rejected, saying `+` takes numbers, with the position

#### Scenario: Zero denominator
- **WHEN** `[Returns] / [Sales]` is evaluated for a group with zero sales
- **THEN** the value is empty and the query succeeds

### Requirement: Row-level dimensions
A dimension calculation SHALL be evaluated for each row before grouping. It SHALL reference dimensions, other dimension calculations and `row([measure])`, meaning the column value behind a model measure on one row. All references SHALL be on one referenced table or on tables it reaches through many-to-one joins; that table is the calculation's base. Aggregates, and `row` of a row count or calculated measure, SHALL be rejected.

#### Scenario: Line value
- **WHEN** a dimension is defined as `row([Quantity]) * [List price]` and the sales table reaches the product table
- **THEN** it is accepted with sales as its base

#### Scenario: Two unrelated facts
- **WHEN** a dimension formula combines `row([Quantity])` from sales with `row([Returned quantity])` from returns
- **THEN** it is rejected, saying no referenced table reaches both

### Requirement: Measure calculations
A measure calculation SHALL combine literals and aggregates: references to measures, optionally with another allowed aggregation; other measure calculations; `sum`, `avg`, `min`, `max`, `count` or `count_distinct` over one dimension or dimension calculation, as that aggregation allows its type; and analytic functions over those. A field used outside an aggregate that is not a measure SHALL be rejected, except as an analytic function's dimension argument, and aggregates SHALL not be nested.

#### Scenario: Ratio of aggregates
- **WHEN** a measure is defined as `[Margin] / [Net amount]`
- **THEN** each group's value is that group's total margin divided by its total net amount, not an average of row ratios

#### Scenario: Sum of a row calculation
- **WHEN** a measure is defined as `sum([Line value])`
- **THEN** each group sums the line value of its rows

#### Scenario: Growth on last year
- **WHEN** a measure is defined as `[Net amount] / year_ago([Net amount], [Year]) - 1`
- **THEN** it is accepted, with Year as a dimension argument rather than a value

### Requirement: Calculation limits
A calculation SHALL be rejected if it references no field (dimension) or no aggregate (measure), exceeds 2,000 characters, or after expansion 200 operations, 20 nesting levels or 20 distinct aggregates, or forms a cycle. A model SHALL hold at most 200 calculations, a report 30, and a query 1,000 expanded operations. Excess SHALL be refused without building the full expansion.

#### Scenario: Cycle
- **WHEN** calculation A references B and B references A
- **THEN** the save is rejected naming both

#### Scenario: Doubling chain
- **WHEN** a query sends 20 calculations that each use the previous one twice
- **THEN** it is refused quickly as too large

#### Scenario: Constant
- **WHEN** a measure is defined as `100`
- **THEN** it is rejected, saying a measure needs an aggregate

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
