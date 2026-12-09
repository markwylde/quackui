# Spec Delta

## MODIFIED Requirements

### Requirement: Exported data is not limited by drawing
A chart of any type SHALL export the returned values of the fields it uses as a flat table. Display limits and drawing omissions, including a crosstab's displayed-column cap, SHALL NOT remove data. A category chart's "Other" rows SHALL be exported as rows whose folded field reads "Other". Data typed into chart settings SHALL NOT be exported. A chart this version can't read SHALL be reported as unavailable.

#### Scenario: Newer chart types
- **WHEN** a user exports a gauge or a combined bar and line chart
- **THEN** the file holds a column for each field the chart uses, with the returned rows

#### Scenario: Wide crosstab
- **WHEN** a crosstab has more column values than the viewer displays
- **THEN** the export holds every returned column

#### Scenario: Chart with hidden categories
- **WHEN** a column chart draws the first 100 of 140 categories and an "Other" column, and is exported
- **THEN** the file holds 101 rows: the 100 categories and a row whose category reads "Other" with the combined values of the other 40

#### Scenario: Split chart with Other on both fields
- **WHEN** a stacked column chart has an "Other" category and an "Other" channel and is exported as XLSX
- **THEN** the rows for them read "Other" as text in the category and channel cells, and every other cell keeps its type

#### Scenario: Sectioned chart with Other
- **WHEN** a chart on a tab sectioned by region in descending order is exported
- **THEN** each region's "Other" row reads "Other" in the category cell, and no named category reads "Other"
