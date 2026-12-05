# analytic-calculations Specification

## Purpose

TBD - created by archiving change analytic-calculations. Update Purpose after archive.

## Requirements

### Requirement: Analytic functions
A measure calculation SHALL be able to use analytic functions, each computed from the rows of the query's own result:
- `running_total(value, [Along])`: the sum of `value` over this row and every earlier row along `[Along]`, ascending;
- `rank(value)` and `rank(value, [Within])`: 1 for the highest `value`; equal values share a rank and the next rank skips (1, 2, 2, 4);
- `percent_of_total(value)` and `percent_of_total(value, [Within])`: `value` divided by the sum of `value`, as a fraction;
- `previous(value, [Along])`: `value` on the nearest earlier row along `[Along]`;
- `year_ago(value, [Along])`: `value` on the row whose `[Along]` is one year earlier.

#### Scenario: Running total by month
- **WHEN** a query asks for Order month and `running_total([Net amount], [Order month])`, and net amount is 10, 20 and 5 in January, February and March
- **THEN** the values are 10, 30 and 35

#### Scenario: Rank with ties
- **WHEN** a query asks for Product and `rank([Quantity])`, and quantities are 9, 7, 7 and 3
- **THEN** the ranks are 1, 2, 2 and 4

#### Scenario: Share of the total
- **WHEN** a query asks for Category and `percent_of_total([Net amount])`, and net amount is 30 and 90
- **THEN** the values are 0.25 and 0.75

#### Scenario: Previous month
- **WHEN** a query asks for Order month and `previous([Quantity], [Order month])`
- **THEN** each month shows the quantity of the month before it in the result, and the first month is empty

#### Scenario: Year on year growth
- **WHEN** a measure is `[Net amount] / year_ago([Net amount], [Order month]) - 1`, and net amount was 100 in March 2025 and 120 in March 2026
- **THEN** March 2026 shows 0.2

### Requirement: Which rows are compared
`running_total`, `previous` and `year_ago` SHALL only compare rows with the same values of every other dimension of the query. `rank` and `percent_of_total` SHALL compare every row of the result, or, with `[Within]`, the rows with the same `[Within]` value.

#### Scenario: Running total restarts per category
- **WHEN** a query asks for Category, Year and `running_total([Quantity], [Year])`
- **THEN** each category's values accumulate over its own years only

#### Scenario: Share within a year
- **WHEN** a query asks for Year, Category and `percent_of_total([Net amount], [Year])`
- **THEN** each year's category values add up to 1

#### Scenario: Related dimension in the query
- **WHEN** a query asks for Year, Order month and `previous([Quantity], [Order month])`
- **THEN** January of each year is empty, because Year is another dimension and the previous month is in another year

### Requirement: Year ago matching
`year_ago` SHALL match by value, not position: for a date, the same date a year back, or the month's last day when that day doesn't exist; for a timestamp, the same instant a year back; for a number, one less, so a number dimension is read as a year.

#### Scenario: Leap day
- **WHEN** a query by Order date has values on 2023-02-28 and 2024-02-29
- **THEN** `year_ago` for 2024-02-29 is the value of 2023-02-28

#### Scenario: Missing year
- **WHEN** a query asks for Year and `year_ago([Quantity], [Year])`, and the result holds 2024 and 2026 but no 2025
- **THEN** 2026 shows an empty value

### Requirement: Analytic arguments
`value` SHALL be a number-valued measure expression without analytic functions. `[Along]` and `[Within]` SHALL each be a bracketed reference to a dimension or dimension calculation, written directly. `year_ago` SHALL need a date or number dimension. Analytic functions SHALL be rejected in dimension calculations, inside an aggregate, and inside another analytic function's value, also through a referenced calculation. Errors SHALL give the position and reason.

#### Scenario: Not a dimension
- **WHEN** a measure is `running_total([Net amount], [Quantity])` and Quantity is a measure
- **THEN** it is rejected, saying the second argument must be a dimension

#### Scenario: Nested
- **WHEN** a measure is `rank(running_total([Net amount], [Year]))`, or `rank([Cumulative])` where Cumulative is a running total calculation
- **THEN** it is rejected, saying analytic functions can't be nested

#### Scenario: Year ago on text
- **WHEN** a measure is `year_ago([Net amount], [Brand])`
- **THEN** it is rejected, saying `year_ago` needs a date or number dimension

#### Scenario: In a dimension calculation
- **WHEN** a dimension calculation uses `rank(...)`
- **THEN** it is rejected, saying analytic functions belong in measures

### Requirement: Empty values in analytic functions
An empty `value` SHALL add nothing to a running total or a total and SHALL give an empty rank and percentage. A running total SHALL be empty until a non-empty value is met. A total of zero SHALL give an empty percentage. A row with an empty `[Along]` value SHALL get an empty result from `running_total`, `previous` and `year_ago`, and SHALL not be used by other rows. `previous` and `year_ago` SHALL be empty when no row matches.

#### Scenario: Zero total
- **WHEN** every value in the result is 0
- **THEN** every `percent_of_total` is empty and the query succeeds

#### Scenario: No year
- **WHEN** some rows have no Year and the query asks for Year and `year_ago([Quantity], [Year])`
- **THEN** the row with no year is empty

#### Scenario: Hidden along dimension
- **WHEN** the caller may not see the Year dimension and a calculation uses `running_total([Quantity], [Year])`
- **THEN** that calculation's values are masked like any calculation using a hidden field

### Requirement: Analytic functions over the query's result
Analytic functions SHALL be computed by the query engine from the query's result rows after every filter, including measure filters on other fields, and before the query's limit (top N). They SHALL see only rows the caller may see under row-level security and only rows inside the filters, so a filter on the along dimension also limits what `previous`, `year_ago` and running totals can reach. A query whose dimensions don't include a function's `[Along]` or `[Within]` SHALL give empty values for that function, without failing.

#### Scenario: Share of all products in a top 5
- **WHEN** a table of Product and `percent_of_total([Net amount])` is sorted by net amount descending with top 5
- **THEN** its 5 percentages are shares of every product's net amount, so they add up to less than 1

#### Scenario: Measure filter first
- **WHEN** a query of Product and `rank([Quantity])` has the measure filter Quantity > 5
- **THEN** ranks are among the products with quantity over 5

#### Scenario: Filtered to one year
- **WHEN** a report is filtered to Order date in 2026 and a table shows Order month with `year_ago([Net amount], [Order month])`
- **THEN** the values are empty, because 2025 rows are outside the filter

#### Scenario: Dimension not in the query
- **WHEN** a query asks for Category and `running_total([Quantity], [Year])` without Year
- **THEN** it succeeds and that column is empty

#### Scenario: Sort by an analytic calculation
- **WHEN** a query is sorted by a `rank([Quantity])` calculation ascending
- **THEN** rows come in rank order

### Requirement: Analytic functions in sections
In a sectioned tab, analytic functions SHALL be computed within each section, as if the block were filtered to the section's value. The section's dimension SHALL count as one of the block's dimensions.

#### Scenario: Rank per region
- **WHEN** a table of Product and `rank([Net amount])` is sectioned by Region
- **THEN** each region's products are ranked from 1 among that region's products

### Requirement: Analytic functions in totals
Totals SHALL compute analytic functions at their own grain over the total rows. A function whose `[Along]` or `[Within]` isn't in the total's dimensions SHALL be empty there. So `percent_of_total` without `[Within]` gives each row or column total's share of the grand total, and 1 for the grand total.

#### Scenario: Crosstab row totals
- **WHEN** a crosstab has Category rows, Year columns, row totals and a grand total, with measures `percent_of_total([Quantity])` and `running_total([Quantity], [Year])`
- **THEN** each category's row total shows its share of all quantity and an empty running total, and the grand total shows 1 and an empty running total

#### Scenario: Column totals along the column dimension
- **WHEN** the same crosstab has column totals
- **THEN** each year's column total shows the running total of all categories' quantity up to that year

### Requirement: Analytic calculation limits
A detail query SHALL refuse a calculation using an analytic function, as it refuses other aggregate calculations. Analytic functions SHALL count towards the calculation limits like other functions.

#### Scenario: Drill-through column
- **WHEN** a detail query asks for a `percent_of_total([Net amount])` calculation
- **THEN** it is refused with 400 `invalid_query` naming that calculation

### Requirement: Analytic functions in the builder
The calculation editor SHALL offer the analytic functions. A table, chart, crosstab or KPI block using a calculation whose `[Along]` or `[Within]` isn't among the block's dimensions (including its tab's section dimension) SHALL say so in the builder, naming the calculation and the dimension, and SHALL still run. A KPI has no dimensions, so `rank` and `percent_of_total` without `[Within]` give 1 there.

#### Scenario: Chart without the along dimension
- **WHEN** a chart of Category with `running_total([Quantity], [Year])` is built
- **THEN** the builder says the running total needs Year in the block, and the chart shows empty values

#### Scenario: KPI with a running total
- **WHEN** a KPI shows `running_total([Quantity], [Year])`
- **THEN** the builder says it needs Year, which a KPI can't have
