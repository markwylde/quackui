# Spec Delta

## ADDED Requirements

### Requirement: Folded dimensions
A query MAY fold up to two of its dimensions, each with a count N from 1 to 1,000. It SHALL keep the first N values of a folded dimension in the order they first appear in the sorted result and combine every other value into one "Other" value. Measures on an "Other" row SHALL be aggregated from the underlying rows, as if those values were one value. With a partition, the first N SHALL be chosen within each partition value.

#### Scenario: Top cities and the rest
- **WHEN** a query asks for company count by city, sorted by count descending, folding city at 3, over 10 cities
- **THEN** it returns the 3 largest cities in order and one "Other" row whose count equals the sum of the other 7 cities' counts

#### Scenario: Non-additive measure
- **WHEN** a query asks for distinct customers by region, folding region at 2, and one customer bought in all four regions
- **THEN** the "Other" row counts that customer once, matching a query filtered to the two other regions

#### Scenario: Measures from two tables
- **WHEN** a query of sales quantity and stock on hand by product, from two fact tables, folds product at 5
- **THEN** each measure on the "Other" row equals that measure aggregated over the products not kept, and stock on hand on "Other" reads the latest date across the combined products, as for one value

#### Scenario: Fewer values than the fold
- **WHEN** a query folds a dimension at 10 and it has 6 values
- **THEN** all 6 rows are returned and there is no "Other" row

#### Scenario: Empty value
- **WHEN** a folded dimension's empty value is among its first N values
- **THEN** it keeps its own row, separate from "Other"

#### Scenario: Two folded dimensions
- **WHEN** a query of sales by product and channel folds product at 5 and channel at 2
- **THEN** each row's product is one of the first 5 products or "Other" and its channel is one of the first 2 channels or "Other", with each combination's sales aggregated from the underlying rows

#### Scenario: Fold per partition
- **WHEN** a query of sales by product, partitioned by region, folds product at 3
- **THEN** each region has its own top 3 products and its own "Other" row

#### Scenario: Masked folded dimension
- **WHEN** a caller whose access masks city runs a query folding city at 3
- **THEN** every city value is empty for them, so there is one row and no "Other"

### Requirement: Folds and measure filters
Measure filters SHALL apply before folding: a row removed by a measure filter SHALL be neither among the first N nor part of "Other". "Other" rows SHALL NOT be filtered again by measure filters.

#### Scenario: Filtered rows stay out of Other
- **WHEN** a query of company count by city keeps cities with count over 100 and folds city at 5
- **THEN** "Other" holds only cities with count over 100 that are not among the first 5

### Requirement: Folds and calculations
Analytic calculations SHALL be computed over the folded rows, with "Other" treated as one more value of its dimension, separate from the empty value. Running total, previous and year ago along a folded dimension SHALL be empty on "Other" rows.

#### Scenario: Percent of total with Other
- **WHEN** a query of percent of total sales by product folds product at 5
- **THEN** the 5 products and "Other" together add up to 100%

### Requirement: Fold validity
A folded field SHALL be one of the query's dimensions and SHALL NOT be its partition. A query SHALL NOT fold the same field twice, fold in a detail query, or set a limit while folding; such queries SHALL get 400 `invalid_query` with a problem naming the field. A fold list that is empty or longer than two, or a count outside 1 to 1,000, SHALL get 400 `bad_request`.

#### Scenario: Fold on a measure
- **WHEN** a query folds a field that is one of its measures
- **THEN** the API answers 400 `invalid_query` naming that field

#### Scenario: Fold on the partition
- **WHEN** a query partitioned by region folds region
- **THEN** the API answers 400 `invalid_query` naming region

#### Scenario: Fold with a limit
- **WHEN** a query folds a dimension and also sets a limit
- **THEN** the API answers 400 `invalid_query`

#### Scenario: Three folds
- **WHEN** a query folds three dimensions
- **THEN** the API answers 400 `bad_request`

### Requirement: Other rows in results
A folded result SHALL return its "Other" rows with an empty value in the folded column and SHALL list, per folded field, the 0-based indexes of the rows that are "Other" for that field and, for each, how many distinct values of the field it combines within its partition. The list SHALL be present, possibly with no rows, whenever the query folds, and absent otherwise. The server row cap and truncation SHALL apply to the folded result as to any other.

#### Scenario: Marked Other row
- **WHEN** a query of count by city folds city at 3 over 10 cities
- **THEN** the result has 4 rows, the 4th has an empty city, and the result marks row index 3 as "Other" for city, combining 7 values

#### Scenario: Other is not an empty value
- **WHEN** a folded city dimension has an empty value outside its first N values
- **THEN** that empty value is counted in "Other" and no row is both an empty city and unmarked

#### Scenario: Nothing folded
- **WHEN** a query folds city at 10 and there are 6 cities
- **THEN** the result lists city with no "Other" rows

#### Scenario: Folded result over the row cap
- **WHEN** a folded, partitioned query returns more rows than the server's row cap
- **THEN** the result is cut at the cap, marked truncated, and its "Other" indexes refer only to returned rows

### Requirement: Order of Other rows
Rows that are "Other" for the first folded field SHALL come after the other rows of their partition. The second fold SHALL NOT change the order of the first field's values. SQL preview SHALL show the folded SQL.

#### Scenario: Category order kept with a folded series
- **WHEN** a query by month ascending and channel folds month at 12 and channel at 2, and February has sales only in folded channels
- **THEN** February's rows still come between January's and March's

### Requirement: Folds in the cache key
Folds SHALL be part of a query's cache key: queries that differ only in their folds SHALL NOT share a cache entry.

#### Scenario: Different fold counts
- **WHEN** the same query runs folding city at 5 and then at 10
- **THEN** the second response is not served from the first's cache entry
