# query-engine Specification

## Purpose
Turn a model and a query spec into correct, safe SQL over the model's DuckDB sources, run it read-only, and return typed, cached results for reports and runs.

## Requirements

### Requirement: Query spec
A query SHALL name dimensions and measures of a model by item id, with optional filters, sort and a limit. A measure MAY instead be named `<measureId>~<aggregation>` to aggregate it another way (see Aggregation override). A query SHALL need at least one dimension or measure, at most 50 fields and 50 filters, and no field twice. The same measure with two different aggregations counts as two fields. A sort or measure filter SHALL only name a field in the query. A malformed body SHALL get 400 `bad_request`; unknown ids or invalid filters SHALL get 400 `invalid_query` with problems naming each item.

#### Scenario: Unknown field rejected
- **WHEN** a query names a measure id that is not in the model
- **THEN** the API answers 400 `invalid_query` with a problem naming that id, and nothing runs

#### Scenario: Empty query rejected
- **WHEN** a query has no dimensions and no measures
- **THEN** the API answers 400

#### Scenario: Wrong number of filter values
- **WHEN** a `between` filter has one value, or an `is_null` filter has any
- **THEN** the API answers 400 `invalid_query` naming the filter's field

### Requirement: Runnable model
A query SHALL run against the model's current version. It SHALL be refused with 409 `source_not_ready` when any source is pending, missing or in error, and otherwise with 409 `model_needs_review` when a source's structure changed or the version no longer validates against the current catalogs (for example a join key that is no longer unique). Preview SHALL apply the same checks.

#### Scenario: Model needs review
- **WHEN** a source of the model changed structure since the current version was saved
- **THEN** a query is refused with 409 `model_needs_review` and the changed sources are listed

#### Scenario: Join key no longer unique
- **WHEN** a dimension key verified unique by statistics gets a duplicate and the source is rescanned
- **THEN** a query is refused with 409 `model_needs_review` naming the join, instead of double-counting

### Requirement: Multi-pass aggregation
Measures SHALL be aggregated per fact table, each fact in its own pass at the requested dimensions, joining only along the model's many-to-one joins. Pass results SHALL be merged on the requested dimensions with nulls equal, so each combination present in any pass appears once and a measure's value is never multiplied by rows of another fact. Columns SHALL be in the requested order.

#### Scenario: Chasm trap avoided
- **WHEN** a query asks for sales quantity and return quantity by product category
- **THEN** each category's sales quantity equals the sum over `sales` alone and its return quantity equals the sum over `returns` alone

#### Scenario: Category with sales but no returns
- **WHEN** a category has sales but no returns
- **THEN** it appears once, with its sales quantity and a null return quantity

#### Scenario: Three facts, first one sparse
- **WHEN** a category is absent from the first fact but present in the second and third
- **THEN** it appears in exactly one row carrying both values

### Requirement: Joins keep fact rows
Within a pass, joins from the fact to dimension tables SHALL be left joins along the model's join paths, so fact rows with a missing or unmatched key still count under a null dimension value unless a filter excludes them. A dimensions-only query SHALL return distinct values from the one table holding all requested dimensions when there is one, and otherwise from the nearest table reaching all of them (dimension tables first, then by fewest joins, then by table name).

#### Scenario: Unmatched key still counted
- **WHEN** a fact row's foreign key has no match in its dimension table
- **THEN** the total over all groups equals the fact's total, with that row under a null group

#### Scenario: Unsold products listed
- **WHEN** a query asks only for product names
- **THEN** every product in the product table is returned, including products with no sales

### Requirement: Incompatible fields
An unreachable grouping or filter dimension SHALL cause 400 `invalid_query` naming the dimension and measure. A dimensions-only query SHALL fail if no table reaches all dimensions. The planner SHALL never cross-join detail rows to make fields compatible.

#### Scenario: Suggest a fact-based distinct count
- **WHEN** a dimension-table count cannot reach a grouping dimension
- **THEN** the error SHALL suggest model measures that count distinct join keys to the counted table from a table that also reaches the grouping dimension.

#### Scenario: Unreachable dimension
- **WHEN** a query combines a retail measure with a web-analytics dimension that no join connects
- **THEN** the API answers 400 naming both, and nothing runs

### Requirement: Aggregations
`sum`, `avg`, `min`, `max`, `count` (non-null values, or rows when the measure has no column) and `count_distinct` SHALL be computed from base rows at the requested grain, never by re-aggregating aggregates, except that a pass MAY be rolled up from a fresh aggregate table whose result is equivalent (see aggregate-tables). A measure's result kind SHALL be number for `sum`, `avg`, `count` and `count_distinct`, and the column's kind for `min` and `max`.

#### Scenario: Average from base rows
- **WHEN** a query asks for average unit price by category
- **THEN** each value equals the average over that category's sales rows, not an average of averages

#### Scenario: Average from an aggregate
- **WHEN** the same query is answered from a fresh aggregate by category and store
- **THEN** each value still equals the average over that category's sales rows

### Requirement: Semi-additive measures
A `semi_additive` measure SHALL aggregate normally when its date dimension is requested. Otherwise it SHALL use only the rows at the latest known value of that date within each requested group, after filters; rows with an unknown date SHALL be ignored, and a group with only unknown dates SHALL get null. The latest date is per group, so snapshots are assumed complete for each date.

#### Scenario: Stock level not summed over time
- **WHEN** a query asks for inventory on-hand quantity by store, without the date
- **THEN** each store's value is its on-hand quantity on that store's latest snapshot date

#### Scenario: Latest within each month
- **WHEN** the same measure is asked by year and month
- **THEN** each month's value is the quantity on that month's latest snapshot date

#### Scenario: Filter before latest
- **WHEN** the query is filtered to dates up to 2024-06-30
- **THEN** each store's value is from its latest snapshot on or before that date

### Requirement: Filters
A filter SHALL name a field, an operator (`eq`, `ne`, `in`, `not_in`, `lt`, `lte`, `gt`, `gte`, `between`, `contains`, `starts_with`, `is_null`, `not_null`, `in_period`) and values matching the field's kind; `contains` and `starts_with` apply to text only, `in_period` to date dimensions only. Dimension filters SHALL apply before aggregation in every pass, measure filters to the merged result. A measure filter on a calculation that uses an analytic function, directly or through another calculation, SHALL be refused with 400 `invalid_query` naming it. `ne` and `not_in` SHALL keep nulls; other comparisons SHALL exclude them. Values SHALL be bound as parameters.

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

#### Scenario: Filter on an analytic calculation
- **WHEN** a query filters a `rank([Quantity])` calculation `lte` 3
- **THEN** the API answers 400 `invalid_query` naming that calculation, and nothing runs

### Requirement: Dates and text rendering
Date filter values SHALL be `YYYY-MM-DD` and compare calendar days in UTC, also for timestamp columns, so `eq` matches the whole day and `between` includes both end days. A dimension of kind `text` over a non-text column SHALL be cast to text for grouping, filtering, sorting and output.

#### Scenario: Events on a day
- **WHEN** a timestamp dimension is filtered `eq` 2024-03-01
- **THEN** events at any time that UTC day match

### Requirement: Sort and limits
Results SHALL be sorted by the requested fields (nulls last), then by the remaining dimensions ascending as tie-breakers. A query MAY set a limit (top N) up to the row cap; without one, the row cap applies. When more rows exist the response SHALL say it is truncated. Results over the configured byte cap SHALL be refused with 422 `query_too_large`.

#### Scenario: Top 5 products
- **WHEN** a query asks for sales quantity by product, sorted descending, limit 5
- **THEN** it returns the 5 largest, in order, marked truncated, the same 5 every time

### Requirement: Sandboxed read-only execution
Queries SHALL run off the API's main thread in a private in-memory DuckDB exposing each source read-only under its alias after introspection's containment checks (DuckDB files and Postgres databases attached `READ_ONLY`, Parquet and CSV files as views), with extension autoloading, spilling to disk and external access disabled, except reading the Parquet and CSV files and the Postgres databases of the model's own sources. Only a single `SELECT` statement SHALL run. Each query SHALL have a timeout and memory limit. A bounded number SHALL run at once and a bounded number wait; beyond that the API SHALL answer 503 `busy`.

#### Scenario: Timeout
- **WHEN** a query runs longer than `QUACKUI_QUERY_TIMEOUT_S`
- **THEN** it is stopped, the API answers 504 `query_timeout`, its slot is released and later queries still run

#### Scenario: Queue full
- **WHEN** more queries arrive than can run or wait
- **THEN** the extra ones get 503 `busy` at once

#### Scenario: Client disconnects
- **WHEN** a caller aborts while its query waits or runs
- **THEN** the query is removed from the queue or stopped

#### Scenario: Files untouched
- **WHEN** queries run against a source
- **THEN** its file's bytes and modification time are unchanged

#### Scenario: Statement that is not a SELECT
- **WHEN** the query sandbox is given a `COPY`, `ATTACH` or other statement that is not a `SELECT`, including one that writes directly to a Parquet or CSV source's own file
- **THEN** it is refused before running and the file is unchanged

#### Scenario: Other Postgres databases stay unreachable
- **WHEN** SQL in the query sandbox of a model with a Postgres source tries to attach another database or a different Postgres server
- **THEN** it is refused

### Requirement: Result format
A result SHALL list columns (field id, label, role, kind, DuckDB type, whether it is masked for the caller, and the model default format it inherits, if any) and rows as arrays in column order. Integers SHALL be JSON numbers within ±2^53 and strings beyond; decimals numbers when they have at most 15 significant digits, else strings; non-finite floats strings; booleans booleans; dates `YYYY-MM-DD`; timestamps ISO 8601 (`Z` only for time-zone-aware types). It SHALL include SQL, parameters, row count, truncation, duration, model version and cache status.

#### Scenario: Typed columns
- **WHEN** a query asks for year and sales quantity
- **THEN** the columns name both fields with their roles and types, and each row is `[year, quantity]` with numbers

#### Scenario: Inherited default format
- **WHEN** a query asks for Net amount, whose measure defaults to Currency GBP, and for "Net amount (Count)"
- **THEN** the Net amount column carries the Currency GBP format and the count column carries none

### Requirement: Result cache
Results SHALL be cached in Postgres under a key hashing the engine version, model id and version, normalised spec, effective limit, the caller's effective row filter and column access, and each source's id, fingerprint and current file size and modification time, and those of its write-ahead log (WAL) or its absence, read at query time; for a Postgres source, its connection version instead of file state. A cached result over a Postgres source SHALL be served only until its TTL expires, since changes in the database can't be detected. A result SHALL not be stored if a file or its WAL changed while it ran. Entries SHALL expire after a TTL (0 disables the cache) and be purged periodically, also when the cache exceeds its total size cap. Callers MAY bypass the cache.

#### Scenario: Repeat query served from cache
- **WHEN** the same query runs twice in a row
- **THEN** the second response says it is cached and returns the same rows

#### Scenario: Data change invalidates
- **WHEN** a source file's data changes (same structure), even before a rescan
- **THEN** the next query runs again and reflects the new data

#### Scenario: Change only in the WAL invalidates
- **WHEN** a change to a source is committed to its WAL and the main file's size and modification time stay the same
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL of a symlinked source
- **WHEN** a source is a symlink to a DuckDB file and a change is committed only to the WAL beside the target file
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL removed between queries
- **WHEN** a result was cached while a source had a WAL, and a checkpoint then removes the WAL
- **THEN** the next query runs again

#### Scenario: Checkpoint while the state is read
- **WHEN** a checkpoint moves a committed change from the WAL into the main file while a query reads their state
- **THEN** a result cached before that change is not served

#### Scenario: Unreadable WAL
- **WHEN** a result was cached while a source had no WAL, and the source's WAL state now can't be read
- **THEN** that cached result is not served

#### Scenario: Source path containing a question mark
- **WHEN** a source's real path contains `?` and a change is committed only to its WAL
- **THEN** the next query runs again and reflects the change

#### Scenario: Unchanged WAL keeps the cache
- **WHEN** a source has a WAL and the same query runs twice without a change
- **THEN** the second response says it is cached

#### Scenario: WAL changes while the query runs
- **WHEN** a source's WAL appears, changes or is removed while a query runs
- **THEN** the result is returned but not stored

#### Scenario: Equivalent specs share an entry
- **WHEN** two specs differ only in the order of filters or of values in an `in` filter
- **THEN** they use the same cache entry

#### Scenario: Different row filters
- **WHEN** users with different effective row filters run the same query
- **THEN** neither receives the other's cached result

#### Scenario: Rule changed
- **WHEN** a user's rule changes and they repeat a cached query
- **THEN** the result reflects the new rule

#### Scenario: Different column access
- **WHEN** a user with full access and one with a column masked run the same query
- **THEN** neither receives the other's cached result

#### Scenario: Postgres connection edited
- **WHEN** a result over a Postgres source is cached and an admin then edits the source's connection details
- **THEN** the next query runs again

#### Scenario: Postgres data within the TTL
- **WHEN** rows change in a Postgres table after a result over it was cached and before the TTL expires
- **THEN** the cached result may be served, and a caller bypassing the cache gets the current data

### Requirement: Query access
A signed-in user SHALL be able to run, batch and preview queries only on models they have use of; admins on all. For any other model the API SHALL answer 404 before compiling, running or reading the cache. Anonymous requests SHALL get 401, and requests failing the origin check 403.

#### Scenario: Viewer runs a query
- **WHEN** a viewer with use of a model posts a query for it
- **THEN** they receive the result

#### Scenario: No use
- **WHEN** a user without use posts a query, batch or SQL preview
- **THEN** each answers 404 and reveals nothing about the model

### Requirement: SQL preview
`POST /api/models/:id/query/sql` SHALL check and compile a spec like a query, including the caller's effective row filter and column access and their refusals, and return its SQL and parameters without running it or touching the cache.

#### Scenario: Preview
- **WHEN** an editor previews a two-fact query
- **THEN** they receive SQL with one aggregation pass per fact and no rows

#### Scenario: Restricted preview
- **WHEN** a UK-restricted user previews a query
- **THEN** the SQL and parameters show their row filter and no values from rules that do not apply to them

### Requirement: Aggregation override
A measure ref `<measureId>~<aggregation>` SHALL aggregate that measure's column with the given aggregation (`sum`, `avg`, `min`, `max`, `count`, `count_distinct`) and keep the measure's additivity. An id that exactly matches a model measure SHALL take precedence over this reading.

#### Scenario: Average instead of sum
- **WHEN** a query asks for Category and `<net amount id>~avg`
- **THEN** each category gets the average net amount per sales line

#### Scenario: Two aggregations side by side
- **WHEN** a query asks for `<net>~sum` and `<net>~max` by Category
- **THEN** both columns are returned, and the sum matches the plain `<net>` measure

#### Scenario: Semi-additive average
- **WHEN** a query asks for on-hand quantity `~avg` by store, without the snapshot date
- **THEN** each store's value is the average over that store's latest snapshot only

### Requirement: Override validity
`sum` and `avg` SHALL need a numeric column, and a row-count measure (no column) SHALL allow only `count`. Any other combination SHALL get 400 `invalid_query` naming the ref.

#### Scenario: Unsuitable aggregation
- **WHEN** a query asks for `<sales count id>~avg`, or `<a text column measure>~sum`
- **THEN** the API answers 400 `invalid_query` naming that ref

### Requirement: Override labels and kinds
An overridden measure's result column SHALL have the ref as its id and the label "<measure label> (<Aggregation>)", unless the ref names the model's own aggregation, which keeps the plain label. `min` and `max` SHALL keep the column's kind; other aggregations give a number.

#### Scenario: Label
- **WHEN** a query asks for `<net>~avg`
- **THEN** the column is labelled "Net amount (Avg)"

#### Scenario: Default named explicitly
- **WHEN** a query asks for `<net>~sum` and Net amount's model aggregation is sum
- **THEN** the column is labelled "Net amount"

### Requirement: Aggregated dimensions
A ref `<dimensionId>~<aggregation>` SHALL be read as a measure over that dimension's column, labelled `<dimension label> (<aggregation label>)`, when no model measure has that exact id. A number dimension SHALL allow `sum`, `avg`, `min`, `max`, `count` and `count_distinct`. Any other dimension SHALL allow `min`, `max`, `count` and `count_distinct`. Any other aggregation SHALL get 400 `invalid_query` naming the ref. `sum`, `min`, `max` and `count` SHALL be additive; `avg` and `count_distinct` SHALL be non-additive.

#### Scenario: Total of a number dimension
- **WHEN** a query asks for Brand and `<list price dimension id>~sum`
- **THEN** each brand gets one row with the sum of its products' list prices

#### Scenario: Unsuitable aggregation of a text dimension
- **WHEN** a query asks for `<brand dimension id>~sum`
- **THEN** the API answers 400 `invalid_query` naming that ref

#### Scenario: Plain dimension unchanged
- **WHEN** a query names the List price dimension by its plain id
- **THEN** it is grouped by, one row per price, as before

#### Scenario: Count distinct across related dimensions
- **WHEN** a derived Count distinct cannot reach a grouping or filter dimension from the counted dimension's table and a shared starting table exists
- **THEN** it SHALL use the same starting table as a dimensions-only query for the grouping, filter and counted dimensions
- **AND** it SHALL count distinct non-null values of the original dimension within each group.

#### Scenario: No shared starting table
- **WHEN** a derived Count distinct and a requested dimension have no shared starting table
- **THEN** the query SHALL fail with the incompatible-fields error.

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

### Requirement: Partitioned queries
A query MAY name one dimension as its partition. Rows SHALL also be grouped by it and ordered by it first, then by the requested sort. A limit SHALL apply within each partition value. For each value, rows SHALL equal those of the same query without a partition filtered to that value, with empty values forming their own partition. The server row cap and byte cap SHALL apply to the whole result.

#### Scenario: Limit per value
- **WHEN** a top 3 query of sales by product is partitioned by region
- **THEN** it returns each region's top 3, matching a separate top 3 query filtered to that region

#### Scenario: Semi-additive by partition
- **WHEN** on-hand quantity is partitioned by store
- **THEN** each store shows the value at its own latest date

#### Scenario: Unreachable partition
- **WHEN** the partition dimension cannot reach a requested measure
- **THEN** the query is refused as incompatible, naming the dimension

### Requirement: Partitions respect row-level security
A partition SHALL be treated as a requested dimension by row-level security, including whether each table can reach the rule dimensions and whether the open-table exception applies. A caller allowed no rows SHALL get no partitions.

#### Scenario: Partition on a table that isn't open
- **WHEN** a limited user queries an open table's field partitioned by a field of a table that isn't open and can't be limited
- **THEN** the query is refused and no values are returned

### Requirement: Cut partitions are reported
A partitioned result SHALL name the partition values whose rows the query limit cut, separately from truncation by the server's row or byte cap.

#### Scenario: One partition cut
- **WHEN** a top 3 query has five matching rows for North and two for South
- **THEN** the result reports North as cut, not South, and is not marked truncated

### Requirement: Queries during a source refresh
A query SHALL NOT be refused because the statistics of a `ready` source are being refreshed. Until the refresh finishes the query SHALL be checked against the source's last catalog and run on the current file.

#### Scenario: Query while statistics are refreshed
- **WHEN** a scan is refreshing a source whose data changed and whose structure did not, and a report on it runs
- **THEN** the query is answered with the file's current data, not a result cached before the change

#### Scenario: Query after a structure change is found
- **WHEN** a scan has found that a source's structure changed and has not introspected it yet
- **THEN** a query on it is refused with 409 `source_not_ready`

#### Scenario: Refresh finds a broken key
- **WHEN** a refresh finds that a join key verified unique by statistics now has a duplicate
- **THEN** queries after the refresh are refused with 409 `model_needs_review`

### Requirement: Exact number filters
A filter on a number field SHALL accept, besides JSON numbers, the strings results use for numbers: a plain decimal (optional `-`, no exponent or extra leading zeros) of more than 15 significant digits, trailing zeros included, or `NaN`, `Infinity` or `-Infinity`. Any other string SHALL be refused.

On an integer or decimal field, a decimal string SHALL be compared exactly for every operator. This SHALL hold whatever JSON numbers are in the same filter (those keep their own comparison), and for values the field's type can't hold.

#### Scenario: Integer beyond 2^53
- **WHEN** a BIGINT dimension holds 9007199254740992 and 9007199254740993 and is filtered `eq` "9007199254740993"
- **THEN** only the row with 9007199254740993 is returned

#### Scenario: Mixed list
- **WHEN** that dimension is filtered `in` [5, "9007199254740993"], or `not_in` the same
- **THEN** 9007199254740992 is not treated as listed, and 5 and 9007199254740993 are; `not_in` keeps nulls

#### Scenario: Mixed range
- **WHEN** that dimension is filtered `between` 0 and "9007199254740992"
- **THEN** 9007199254740993 is not returned

#### Scenario: Long decimal
- **WHEN** a DECIMAL dimension is filtered by a value of more than 15 significant digits that a query returned as a string
- **THEN** only that value matches

#### Scenario: Measure filter
- **WHEN** a query filters a sum by a string it returned for that sum
- **THEN** the group with that sum is returned, and groups whose sum differs by 1 are not

#### Scenario: Value the type can't hold
- **WHEN** an INTEGER dimension is filtered `lt`, `eq` or `ne` "9007199254740993", or a BIGINT one `gt` "9007199254740992.5"
- **THEN** `lt` matches every non-null row, `eq` none, `ne` all, and `gt` those from 9007199254740993 up, without an error

#### Scenario: Not a number
- **WHEN** a number field is filtered by "abc", "5" or "1e20"
- **THEN** the API answers 400 `invalid_query` naming the field

### Requirement: Memory limit error
A running query stopped because it reached its memory limit SHALL be refused with 422 `query_out_of_memory` and a message naming the limit in MB. In a batch that completes it SHALL fail only its own query. `query_too_large` SHALL only mean a result over the byte cap.

#### Scenario: Small result, large query
- **WHEN** a query whose result is one row needs more than `QUACKUI_QUERY_MEMORY_MB`
- **THEN** the API answers 422 `query_out_of_memory` with a message naming that limit, and later queries still run

#### Scenario: One query of a batch
- **WHEN** one query of a batch reaches the memory limit
- **THEN** its outcome is `query_out_of_memory` and the batch's other queries return their results

#### Scenario: Words in another error
- **WHEN** a running query fails in DuckDB for another reason and the error text quotes "out of memory" or "memory limit"
- **THEN** the API answers 500 `query_failed`

#### Scenario: Result over the byte cap
- **WHEN** a result is larger than the byte cap
- **THEN** the API still answers 422 `query_too_large`

### Requirement: Case-insensitive text filters
A `contains` or `starts_with` filter MAY set `ignoreCase`. With it true, the filter SHALL test for the value as a literal substring or prefix after lower-casing both the field's text and the value, without folding accents or expanding characters. False SHALL mean the same as absent on any operator: case-sensitive. A true `ignoreCase` on any other operator SHALL be refused. The value SHALL still be bound as a parameter, and filters whose effective setting differs SHALL not share a cached result.

#### Scenario: Contains ignoring case
- **WHEN** a query filters brand `contains` "abc" with `ignoreCase` and the data has "ABC Toys" and "Xabcy"
- **THEN** both brands are returned

#### Scenario: Starts with ignoring case
- **WHEN** a query filters brand `starts_with` "AB" with `ignoreCase` and the data has "abc Toys" and "Cab"
- **THEN** only "abc Toys" is returned

#### Scenario: Unflagged filter stays case-sensitive
- **WHEN** a query filters brand `contains` "abc" without `ignoreCase` and the data has only "ABC Toys"
- **THEN** no rows are returned

#### Scenario: Accents are not folded
- **WHEN** a query filters name `contains` "É" with `ignoreCase` and the data has "café" and "cafe"
- **THEN** only "café" is returned

#### Scenario: Characters are not expanded
- **WHEN** a query filters street `contains` "STRASSE" with `ignoreCase` and the data has "Hauptstraße"
- **THEN** no rows are returned

#### Scenario: Nulls and non-text columns
- **WHEN** a text dimension over a numeric column is filtered `starts_with` "1a" with `ignoreCase` and some rows are null
- **THEN** the text of the value is compared and null rows are excluded

#### Scenario: False is the same as absent
- **WHEN** a query filters brand `eq` "abc" with `ignoreCase` false
- **THEN** it runs as the same query without the flag

#### Scenario: Pattern characters are literal
- **WHEN** a query filters name `contains` "%" with `ignoreCase`
- **THEN** only names holding a percent sign are returned

#### Scenario: Flag on another operator
- **WHEN** a query filters brand `eq` "abc" with `ignoreCase` true
- **THEN** the API answers 400 `invalid_query` naming the field

#### Scenario: Separate cache entries
- **WHEN** the same `contains` query is run with and without `ignoreCase`
- **THEN** each run returns its own rows

### Requirement: Detail queries
A query MAY set `detail` naming one model measure, the anchor. It SHALL return one row per row of the table that measure would be aggregated from for the query's fields, without grouping, dimensions as in an aggregate query and measures as each row's value. Filters, limit, row cap, truncation and result format SHALL work as for other queries; rows SHALL be ordered by the requested sort, then every column.

#### Scenario: Rows behind a total
- **WHEN** a detail query anchored on sales quantity asks for Order id, Product category and Net amount filtered to Category "Bikes"
- **THEN** it returns one row per Bikes sales row with each row's net amount, and their sum equals the aggregate Net amount for Bikes

#### Scenario: Semi-additive anchor
- **WHEN** a detail query is anchored on a stock level measure over Date and its filters don't fix one date
- **THEN** it returns only the rows at the latest date among the rows the caller may see, the rows the aggregate reads

#### Scenario: Semi-additive anchor without its date
- **WHEN** a detail query is anchored on a semi-additive measure whose date dimension no join from its table reaches
- **THEN** it is refused with 400 `invalid_query` naming the anchor, rather than listing every snapshot

#### Scenario: Aggregated dimension as the anchor
- **WHEN** a detail query is anchored on a dimension aggregated as a distinct count
- **THEN** it is refused with 400 `invalid_query` naming the anchor

#### Scenario: Cut by the limit
- **WHEN** a detail query with limit 500 matches 2,000 rows
- **THEN** it returns 500 rows marked truncated

### Requirement: Detail query validity
A detail query SHALL be refused with 400 `invalid_query`, running nothing, when its anchor is not a model measure, when a field is an aggregate calculation or an aggregation override, when a measure has no column or row formula, when it filters on a measure or sets a partition, or when a field's table can't be reached from the anchor's table through the model's joins. Problems SHALL name the item.

#### Scenario: Row count measure
- **WHEN** a detail query asks for a row count measure with no column
- **THEN** it is refused with 400 `invalid_query` naming that measure

#### Scenario: Unreachable field
- **WHEN** a detail query anchored on a returns measure asks for a dimension only the sales table reaches
- **THEN** it is refused with 400 `invalid_query` naming that dimension

#### Scenario: Aggregate calculation
- **WHEN** a detail query asks for a measure calculation `[Net amount] / [Quantity]`
- **THEN** it is refused with 400 `invalid_query` naming that calculation

### Requirement: Detail queries under row security
A detail query SHALL apply the caller's effective row filter to its rows. For a rule-limited caller it SHALL be refused with 403 `row_security_unreachable` when the anchor's table can't reach every dimension in their applicable rules.

#### Scenario: Restricted detail
- **WHEN** a UK-restricted user runs a detail query on sales
- **THEN** only UK sales rows are returned

#### Scenario: Unreachable rule
- **WHEN** a user's rule is on a dimension the anchor's table can't reach
- **THEN** the detail query is refused with 403 `row_security_unreachable`

### Requirement: Detail queries in the cache key
A detail query and an aggregate query with the same fields SHALL NOT share a cached result, nor SHALL detail queries with different anchors. Queries without `detail` SHALL keep their cache keys. Batches and SQL preview SHALL accept detail queries.

#### Scenario: Same fields, other mode
- **WHEN** a user runs an aggregate query and then a detail query with the same dimensions and filters
- **THEN** the detail query is not answered from the aggregate query's cache

#### Scenario: Detail in a batch
- **WHEN** a batch holds one aggregate and one detail query
- **THEN** each answers in its own mode

### Requirement: Parquet source execution
A query over Parquet sources SHALL run under the same limits and sandbox as any other query. Besides the model's DuckDB sources, only the resolved, contained Parquet files of that model's sources SHALL be readable while it runs, and no file SHALL be writable.

#### Scenario: Parquet measure by dimension
- **WHEN** a query sums a column of a Parquet source by another of its columns
- **THEN** the result equals the same aggregation computed over the file directly

#### Scenario: Join across formats
- **WHEN** a model joins a Parquet source to a table of a DuckDB source and a query uses fields of both
- **THEN** it returns correct joined results

#### Scenario: Other files stay unreadable
- **WHEN** SQL in the query sandbox reads a Parquet file in the same folder that is not a source of the model
- **THEN** it is refused

#### Scenario: Symlink swapped before a query
- **WHEN** a Parquet source's file or a parent folder is replaced by a symbolic link leading outside the allowed folders, and a query runs
- **THEN** the query fails and the target is not read

#### Scenario: Files untouched
- **WHEN** queries run against a Parquet source
- **THEN** its bytes and modification time are unchanged

#### Scenario: Changed file not served from cache
- **WHEN** a Parquet file is replaced by one with the same columns, different rows and a different size or modification time, and the same query runs again
- **THEN** the result reflects the new rows

#### Scenario: Row and column security
- **WHEN** a viewer with a row rule or a hidden column on a model over a Parquet source runs a query
- **THEN** rows are filtered and the column is withheld as for a DuckDB source

### Requirement: CSV source execution
A query over CSV sources SHALL run under the same limits and sandbox as any other query, reading each CSV file with the dialect and column types recorded at its source's last successful introspection. Besides the model's DuckDB sources, only the resolved, contained Parquet and CSV files of that model's sources SHALL be readable while it runs, and no file SHALL be writable. A cached result SHALL NOT be served once the CSV source has been introspected again since it was computed. A CSV source without a valid recorded dialect SHALL NOT be queried.

#### Scenario: CSV measure by dimension
- **WHEN** a query sums a column of a CSV source by another of its columns
- **THEN** the result equals the same aggregation computed over the file directly with the recorded dialect

#### Scenario: Join across formats
- **WHEN** a model joins a CSV source to a Parquet source and to a table of a DuckDB source and a query uses fields of all three
- **THEN** it returns correct joined results

#### Scenario: Other files stay unreadable
- **WHEN** SQL in the query sandbox reads a CSV file in the same folder that is not a source of the model
- **THEN** it is refused

#### Scenario: Symlink swapped before a query
- **WHEN** a CSV source's file or a parent folder is replaced by a symbolic link leading outside the allowed folders, and a query runs
- **THEN** the query fails and the target is not read

#### Scenario: Changed file not served from cache
- **WHEN** rows are appended to a CSV file, changing its size or modification time, and the same query runs again
- **THEN** the result reflects the new rows

#### Scenario: Changed settings not served from cache
- **WHEN** an admin changes a CSV source's null text, it is re-read with the same columns and the same query runs again
- **THEN** the result reflects the new setting

### Requirement: Fresh query batches

A signed-in caller SHALL be able to submit an ordered batch of query specs with an expected model version. The engine SHALL use one matching model version, bypass the result cache, and apply the existing read-only query limits. A completed batch SHALL return ordered query outcomes and one completion time. A batch-wide failure SHALL return an error without outcomes or a completion time.

#### Scenario: Cached results exist

- **WHEN** a viewer submits a batch for a current model version and cached results exist for its specs
- **THEN** the engine executes fresh queries and returns results in request order with one batch completion time

#### Scenario: Model version no longer matches

- **WHEN** the expected model version differs from the current model version at batch start
- **THEN** the engine returns 409 `model_version_mismatch` with the current version and supplies no batch outcomes

#### Scenario: A block query fails

- **WHEN** one or more individual specs fail with `invalid_query` or `query_too_large`
- **THEN** the batch completes with fresh results for successful specs and a structured error for each failed spec in that spec's position in the response

#### Scenario: Execution is unavailable

- **WHEN** the engine runs out of worker slots and cannot enqueue a query
- **THEN** the engine returns 503 `busy` with `Retry-After` and supplies no batch outcomes

### Requirement: Query batch limits and cancellation

The engine SHALL enforce a batch request byte limit before JSON parsing, a separate aggregate response byte limit, and a whole-batch deadline that includes queueing and source checks. Cancellation from the public HTTP route SHALL reach the batch executor. The public route and API SHALL allow the batch to run until its deadline and return its terminal response.

#### Scenario: Request body is too large

- **WHEN** the batch body exceeds 8 MiB, including for a streamed request with no declared length
- **THEN** the API stops reading the body and returns 413 `too_large` before parsing JSON

#### Scenario: The batch exceeds its result budget

- **WHEN** the combined results exceed the batch's byte limit
- **THEN** the engine returns 422 `batch_result_too_large` with the budget and the largest staged query results by index and supplies no batch outcomes

#### Scenario: Whole-batch deadline expires between individual query timeouts

- **WHEN** the batch reaches its deadline even though the current query has time left on its individual timeout
- **THEN** the engine cancels remaining work and the public route returns 504 `query_timeout` without batch outcomes

#### Scenario: Browser disconnects during refresh

- **WHEN** the caller cancels a batch through the public route while a query waits or runs
- **THEN** the queued or running work is cancelled and no remaining queries are started

### Requirement: Source stability during query batches

The engine SHALL check the connected file sources and their DuckDB write-ahead logs, and the connection version of Postgres sources, across the full batch. It SHALL reject the batch with retryable 409 `source_changed` if it detects a source change during execution.

#### Scenario: Source data is updated before refresh

- **WHEN** a DuckDB file gets new rows before the batch starts and its schema remains compatible
- **THEN** all queries run against the updated data without requiring a catalog rescan

#### Scenario: File is replaced between queries

- **WHEN** a source file is replaced while a fresh batch is executing
- **THEN** the engine rejects the batch and returns no results or completion time

#### Scenario: Write-ahead log changes independently

- **WHEN** a source's DuckDB write-ahead log appears, changes, or disappears between queries while the main file's metadata remains stable
- **THEN** the engine rejects the batch with `source_changed`

#### Scenario: Postgres rows change during a batch

- **WHEN** rows are inserted into a Postgres source's table while a fresh batch is executing
- **THEN** the batch completes, and each query reflects the data at the time it ran

#### Scenario: Postgres connection edited during a batch

- **WHEN** an admin edits a Postgres source's connection details while a fresh batch on it is executing
- **THEN** the engine rejects the batch with `source_changed`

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
