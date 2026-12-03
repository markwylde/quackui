# value-formats Specification

## Purpose

Value formats say how a number or date value is shown to people: the format kinds, the custom number pattern language, and how a field's effective format is resolved from a report override and its model default.

## Requirements

### Requirement: Format kinds
A value format SHALL be one of: Number (0–6 decimals, optional thousands separator); Percent (0–6 decimals, the value times 100); Currency (an ISO 4217 code of three capital letters and 0–6 decimals, with the currency's symbol and digit grouping); Compact (scaled with the viewer's locale's short notation, such as K and M in English, with at most 0–6 decimals); Custom (a number pattern); or Date, Month or Year for dates.

#### Scenario: Currency
- **WHEN** 1234567.5 is shown as Currency GBP with 2 decimals in an English locale
- **THEN** it reads `£1,234,567.50`, and -42 reads `-£42.00`

#### Scenario: Compact
- **WHEN** 1234567 is shown as Compact with 1 decimal in an English locale
- **THEN** it reads `1.2M`, 950 reads `950` and -15300 reads `-15.3K`

#### Scenario: Invalid currency code
- **WHEN** a format names the currency `pounds`
- **THEN** it is refused as invalid

### Requirement: Custom number patterns
A custom pattern SHALL be 1–64 characters in one or two sections separated by `;`, positive (and zero) then negative. A section SHALL hold one number placeholder: integer digits of `#`s then at least one `0`, with an optional `,` between digits for grouping; optionally `.` and 1–6 decimal digits of at least one `0` then `#`s; and optional trailing `,`s each dividing by 1,000. A section MAY add `%` (times 100) and literal text before and after.

#### Scenario: Grouped with decimals
- **WHEN** 1234.5 is shown with the pattern `#,##0.00`
- **THEN** it reads `1,234.50` in an English locale

#### Scenario: Optional decimals
- **WHEN** 3.14159, 3.1 and 3 are shown with `0.0#`
- **THEN** they read `3.14`, `3.1` and `3.0`

#### Scenario: Patterns a spreadsheet would show differently
- **WHEN** an editor enters `0.##` or `#,###`
- **THEN** it is refused, saying a pattern needs a `0` before and after the decimal point

#### Scenario: Scaling and literal text
- **WHEN** 2500000 is shown with `"£"#,##0.0,,"M"`
- **THEN** it reads `£2.5M`

#### Scenario: Negative section
- **WHEN** -1234 is shown with `#,##0;(#,##0)`
- **THEN** it reads `(1,234)`

#### Scenario: Negative without its own section
- **WHEN** -42 is shown with `"£"0`
- **THEN** it reads `-£42`, with the minus sign before the literal text

#### Scenario: Percent in a pattern
- **WHEN** 0.256 is shown with `0.0%`
- **THEN** it reads `25.6%`

### Requirement: Custom pattern literals
Literal text SHALL be written in double quotes, which cannot themselves contain a quote, or be one of the unquoted characters space, `$ € £ ¥ ₹ + - ( ) / :`. Any other character outside quotes, a missing or second number placeholder, more than two sections or an unclosed quote SHALL make the pattern invalid, and an invalid pattern SHALL be refused wherever a format is saved, naming the problem.

#### Scenario: Unquoted letters
- **WHEN** an editor enters the pattern `0 units`
- **THEN** it is refused, saying text must be quoted, and `0 "units"` is accepted

#### Scenario: No placeholder
- **WHEN** an editor enters the pattern `"N/A"`
- **THEN** it is refused, saying the pattern needs a number placeholder

### Requirement: Which values a format applies to
Number, Percent, Currency, Compact and Custom SHALL apply to numbers, including numbers sent as decimal strings; Date, Month and Year SHALL apply to dates and timestamps and change only how a value is shown, never how rows are grouped. A value the format does not apply to SHALL be shown as with no format, and an empty value SHALL stay empty. Separators SHALL follow the viewer's locale.

#### Scenario: Text under a number format
- **WHEN** a column with a Currency format holds the text "n/a"
- **THEN** the cell shows `n/a`

#### Scenario: Month on a daily field
- **WHEN** a crosstab's day-level Order date field is shown as Month
- **THEN** each day is still its own column, and 2024-03-04 and 2024-03-05 both read `Mar 2024`

### Requirement: Effective format of a field
Where a block shows a field, its effective format SHALL be the block's format for that field when set, else the model default of its dimension or measure, else Automatic. A ref that aggregates a measure with Count or Count distinct other than the measure's own aggregation, or aggregates a dimension with Count or Count distinct, SHALL not inherit the model default; any other aggregation SHALL. Calculations SHALL have no model default.

#### Scenario: Model default used
- **WHEN** the Net amount measure has the default Currency GBP and a table shows it without a column format
- **THEN** the column shows `£1,234.50`

#### Scenario: Report override wins
- **WHEN** the same table sets the Net amount column to Compact
- **THEN** the column shows `1.2K`

#### Scenario: Count does not inherit
- **WHEN** a table shows "Net amount (Count)"
- **THEN** it shows plain counts, not currency

#### Scenario: A count measure keeps its own default
- **WHEN** the row-count measure Orders has the default Custom `#,##0" orders"`
- **THEN** a table showing Orders reads like `1,234 orders`

#### Scenario: Average inherits
- **WHEN** a table shows "Net amount (Avg)"
- **THEN** it shows currency
