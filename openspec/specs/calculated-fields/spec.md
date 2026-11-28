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
- `concat`, `upper`, `lower`, `trim`, `length`, `substring`, `contains`;
- `year`, `quarter`, `month`, `day`, `days_between`.

#### Scenario: Price band
- **WHEN** a dimension is defined as `if([List price] >= 100, "Premium", "Standard")`
- **THEN** it is accepted as a text dimension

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
A measure calculation SHALL combine literals and aggregates: references to measures, optionally with another allowed aggregation; other measure calculations; and `sum`, `avg`, `min`, `max`, `count` or `count_distinct` over one dimension or dimension calculation, as that aggregation allows its type. A field used outside an aggregate that is not a measure SHALL be rejected, and aggregates SHALL not be nested.

#### Scenario: Ratio of aggregates
- **WHEN** a measure is defined as `[Margin] / [Net amount]`
- **THEN** each group's value is that group's total margin divided by its total net amount, not an average of row ratios

#### Scenario: Sum of a row calculation
- **WHEN** a measure is defined as `sum([Line value])`
- **THEN** each group sums the line value of its rows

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
