## ADDED Requirements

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
