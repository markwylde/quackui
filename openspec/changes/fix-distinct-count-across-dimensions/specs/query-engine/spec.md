## MODIFIED Requirements

### Requirement: Incompatible fields
An unreachable grouping or filter dimension SHALL cause 400 `invalid_query` naming the dimension and measure. A dimensions-only query SHALL fail if no table reaches all dimensions. The planner SHALL never cross-join detail rows to make fields compatible.

#### Scenario: Suggest a fact-based distinct count
- **WHEN** a dimension-table count cannot reach a grouping dimension
- **THEN** the error SHALL suggest model measures that count distinct join keys to the counted table from a table that also reaches the grouping dimension.

#### Scenario: Unreachable dimension
- **WHEN** a query combines a retail measure with a web-analytics dimension that no join connects
- **THEN** the API answers 400 naming both, and nothing runs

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

