## ADDED Requirements

### Requirement: Dimension aggregation in reports
In the report editor, a dimension in a zone that accepts measures SHALL offer an aggregation control on its chip, in the Properties panel and in the block's context menu. The control SHALL offer None (each value) plus the aggregations the query engine accepts for that dimension. Choosing one SHALL store `<dimensionId>~<aggregation>` in place of the dimension. Choosing None SHALL store the plain dimension id again. Where a zone accepts only measures, None SHALL not be offered. The change SHALL keep the field's position and SHALL be one undo step.

#### Scenario: Sum list price by brand
- **WHEN** an editor has Brand and List price in a table and chooses Sum on List price
- **THEN** the column reads "List price (Sum)" and the table shows one row per brand

#### Scenario: Back to each value
- **WHEN** the editor chooses None on "List price (Sum)"
- **THEN** the column reads "List price" and lists each price again

#### Scenario: Dropped onto values
- **WHEN** an editor drops List price onto a chart's Values
- **THEN** the chart shows "List price (Sum)"; a text dimension such as Brand shows "Brand (Count distinct)"
