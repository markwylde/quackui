# Spec Delta

## MODIFIED Requirements

### Requirement: Block export
Each table, crosstab, chart and KPI block with data SHALL offer export as CSV and as XLSX. A table SHALL export its columns in order with their header text, and a crosstab its pivoted grid with the totals it shows.

#### Scenario: Table as CSV
- **WHEN** a user exports a table titled "Sales by country" as CSV
- **THEN** a UTF-8 CSV downloads with one header row of the column headers and one row per result row, in the table's sort order

#### Scenario: Crosstab with totals
- **WHEN** a user exports a crosstab with row, column and grand totals
- **THEN** the file holds the grid with row and column headers and the engine-computed totals

#### Scenario: KPI as CSV
- **WHEN** a user exports a KPI block as CSV
- **THEN** the file holds one header row and one row with the KPI's values
