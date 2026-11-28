## ADDED Requirements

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
