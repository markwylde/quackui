# Spec Delta

## MODIFIED Requirements

### Requirement: Aggregations
`sum`, `avg`, `min`, `max`, `count` (non-null values, or rows when the measure has no column) and `count_distinct` SHALL be computed from base rows at the requested grain, never by re-aggregating aggregates, except that a pass MAY be rolled up from a fresh aggregate table whose result is equivalent (see aggregate-tables). A measure's result kind SHALL be number for `sum`, `avg`, `count` and `count_distinct`, and the column's kind for `min` and `max`.

#### Scenario: Average from base rows
- **WHEN** a query asks for average unit price by category
- **THEN** each value equals the average over that category's sales rows, not an average of averages

#### Scenario: Average from an aggregate
- **WHEN** the same query is answered from a fresh aggregate by category and store
- **THEN** each value still equals the average over that category's sales rows
