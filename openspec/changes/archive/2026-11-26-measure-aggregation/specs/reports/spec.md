## ADDED Requirements

### Requirement: Measure aggregation in reports
In the report editor every measure in a block SHALL show its aggregation, and an editor SHALL be able to change it from the measure's chip, the properties panel or the block's context menu. Only aggregations the query engine accepts for that measure SHALL be offered. The viewer and runs SHALL show the overridden label.

#### Scenario: Choose an aggregation after dropping
- **WHEN** an editor drops Net amount onto a table and chooses Average from its chip
- **THEN** the column header reads "Net amount (Avg)" and the values are averages

#### Scenario: Only suitable choices
- **WHEN** an editor opens the aggregation menu of Sales count, a count of rows
- **THEN** only Count is offered

#### Scenario: Same measure twice
- **WHEN** an editor sets Net amount in a table to Max, then drops Net amount onto the table again
- **THEN** the table shows both "Net amount (Max)" and "Net amount"

#### Scenario: Aggregation already in the block
- **WHEN** a table has "Net amount" and "Net amount (Max)", and the editor opens the menu on the Max one
- **THEN** Sum is disabled as already in this block, and nothing changes

### Requirement: Canonical aggregation refs
A measure dropped from the field tree SHALL start with the model's aggregation and be stored by its plain id. Choosing another aggregation SHALL store `<measureId>~<aggregation>`; choosing the model's aggregation again SHALL store the plain id.

#### Scenario: Back to the model default
- **WHEN** an editor sets Net amount to Average and then back to Sum, the model's aggregation
- **THEN** the column reads "Net amount" and the stored field is the plain measure id

### Requirement: Changed aggregation keeps its place
Changing a measure's aggregation SHALL keep its position, its sorts and measure filters SHALL follow it to the new ref, and the change SHALL be one undo step. Turn into SHALL keep refs like any other field. Filters SHALL be able to target each aggregation of a measure separately.

#### Scenario: Sort follows the aggregation
- **WHEN** a table sorted by Net amount descending has that measure switched to Max
- **THEN** the table stays sorted by the Max column, descending, and Undo restores Sum

#### Scenario: Turn into keeps the aggregation
- **WHEN** a table with Category and "Net amount (Avg)" is turned into a column chart
- **THEN** the chart's values show "Net amount (Avg)"
