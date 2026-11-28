# Spec Delta

## ADDED Requirements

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
