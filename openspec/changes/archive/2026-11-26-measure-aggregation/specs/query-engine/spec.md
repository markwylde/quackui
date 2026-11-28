## MODIFIED Requirements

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

## ADDED Requirements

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
