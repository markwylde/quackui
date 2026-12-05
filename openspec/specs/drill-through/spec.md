# drill-through Specification

## Purpose

Let readers go from an aggregate in a report (a table or crosstab cell, a chart mark or a KPI value) to the rows behind it, either as a list of detail rows or by opening another report filtered to the same context.

## Requirements

### Requirement: Drill-through setting
A table, chart, crosstab or KPI block SHALL have an optional drill-through setting, absent by default, that is either Show rows, with 1 to 50 columns and an optional row limit of 1 to 10,000 (500 when absent), or Open report, naming one report. Text and image blocks SHALL NOT have one. The setting SHALL be saved with the report and kept by duplicate, copy and paste, and Turn into.

#### Scenario: Turned on with columns
- **WHEN** an editor turns on Show rows for a table with Order id, Order date and Net amount and saves
- **THEN** the report reopens with that setting and a row limit of 500

#### Scenario: Off by default
- **WHEN** an editor adds a new chart
- **THEN** it has no drill-through setting and its marks open nothing

### Requirement: Drill-through validation
Saving a report SHALL refuse, naming the block, a drill-through setting on a block without a measure, an unknown or duplicate column, a column that is an aggregate calculation or a measure without a row value (a row count), a row limit out of range, or a target that is the report itself. A target that is missing or not readable SHALL NOT block saving.

#### Scenario: Target is the same report
- **WHEN** an editor saves Open report naming the report being edited
- **THEN** the save is refused with a problem naming the block

#### Scenario: Aggregate calculation as a column
- **WHEN** an editor saves Show rows with the report calculation `[Net amount] / [Quantity]` as a column
- **THEN** the save is refused with a problem naming the block and that calculation

### Requirement: Opening detail rows
In the report viewer, when a block has drill-through, a reader SHALL be able to open it from a table measure cell, a crosstab measure cell including total cells, a chart mark, or a KPI value. A dimension cell SHALL keep drilling along its hierarchy. In the editor, drill-through SHALL NOT open.

#### Scenario: Table cell
- **WHEN** a reader clicks the Net amount cell of the UK, 2024 row in a table with drill-through
- **THEN** detail rows for UK and 2024 open

#### Scenario: Chart mark with a hierarchy
- **WHEN** a reader clicks a column of a chart whose category can also drill down to the next level
- **THEN** a menu offers both drilling down and viewing rows

#### Scenario: Grand total
- **WHEN** a reader clicks a crosstab's grand total cell
- **THEN** detail rows open filtered only by the report, block, drill and section context

### Requirement: Drill-through context
The rows SHALL be filtered by the report's filters and prompt answers, the block's filters on dimensions, the block's hierarchy drill, the section value, a KPI's own comparison period, and the clicked cell's or mark's dimension values; an empty value SHALL match empty values. Filters on measures SHALL NOT apply. Period filters SHALL use the dates the block's result was computed with.

#### Scenario: Context with an empty value
- **WHEN** a reader opens rows from a crosstab cell whose Region is empty and Year is 2024
- **THEN** the rows are those with no region in 2024, within the report's filters

#### Scenario: Measure filter dropped
- **WHEN** a table shows only regions with Net amount over 1000 and a reader opens rows for UK
- **THEN** every UK row within the other filters is listed, whatever its amount

#### Scenario: KPI with its own period
- **WHEN** a reader opens rows from a KPI whose comparison has its own period "This month"
- **THEN** the rows are those of this month only

#### Scenario: Period resolved once
- **WHEN** a block filtered to "This month" was computed before midnight and a reader opens rows after it
- **THEN** the rows are for the month the block shows

### Requirement: Points that can't be matched
A cell or mark whose dimension or section value is masked, or is a date value that isn't a whole day, SHALL NOT offer drill-through.

#### Scenario: Timestamp value not offered
- **WHEN** a table groups by an order timestamp and a reader hovers a measure cell
- **THEN** the cell offers no drill-through, because its context can't be matched exactly

### Requirement: Detail rows dialog
Show rows SHALL open a dialog titled with the block's title, naming the table whose rows are listed, listing the context as field and value pairs and the rows in the chosen columns and order, with the model's formats. Columns the listed table can't reach SHALL be left out and named. When rows were cut by the row limit or the server row cap, it SHALL say how many rows are shown. Errors SHALL be shown in the dialog with a retry.

#### Scenario: Limit reached
- **WHEN** 2,000 rows match and the row limit is 500
- **THEN** the dialog shows 500 rows and says only the first 500 are shown

#### Scenario: Column of another fact
- **WHEN** Show rows lists Order id and Return reason and a reader opens rows of a sales cell where Return reason is only reachable from returns
- **THEN** the dialog lists sales rows with Order id and says Return reason isn't shown for these rows

#### Scenario: Field hidden from the reader
- **WHEN** a Show rows column is hidden from the reader by column security
- **THEN** the dialog says that field isn't available to them and shows no rows

### Requirement: Detail rows respect access
Detail rows SHALL be read as the reader, with their effective row filter, column access and the server row cap, exactly as their other queries. A reader without use of the model SHALL see no rows.

#### Scenario: Restricted reader
- **WHEN** a reader limited to the UK opens rows from a grand total
- **THEN** only UK rows are listed

#### Scenario: Masked column
- **WHEN** a Show rows column is masked for the reader
- **THEN** its values show as "•••"

### Requirement: Detail rows need a measure
Detail rows SHALL list rows of the table the clicked measure is aggregated from; for a calculation, of the first model measure it uses; for a KPI, of its measure; for a chart mark, of its series' measure, else the chart's first measure. A cell of an aggregated dimension, or with no such measure, SHALL NOT offer drill-through.

#### Scenario: Rows of the clicked measure
- **WHEN** a crosstab shows Net amount from sales and Returned quantity from returns and a reader clicks a Returned quantity cell
- **THEN** the dialog lists returns rows

### Requirement: Open a target report
Open report SHALL open the target in the viewer with the context as filters on every data block and a banner listing them that clears them. While they apply, export, print and schedule SHALL be unavailable. A target the reader can't open SHALL show the not found page.

#### Scenario: Target report
- **WHEN** a reader clicks the UK, 2024 cell of a block whose drill-through opens "Order detail"
- **THEN** "Order detail" opens with every block filtered to UK and 2024, and a banner says so

#### Scenario: Export while filtered
- **WHEN** a reader opens the export menu of a target with context filters
- **THEN** export is unavailable until they clear the filters

#### Scenario: Clear
- **WHEN** the reader clears the banner
- **THEN** the report shows its unfiltered data

### Requirement: Target context that can't apply
In a target report, context filters on fields the target doesn't know, on fields a block's measures can't reach (for that block), or beyond a block's 50-filter limit SHALL be skipped and named in the banner. A point whose context would need more than 50 filters SHALL NOT offer Open report.

#### Scenario: Report calculation in the context
- **WHEN** the context includes a report calculation of the source report
- **THEN** the target skips that filter and the banner names it

#### Scenario: Field another fact can't reach
- **WHEN** the context has Order id and the target has a returns block that can't reach Order id
- **THEN** that block shows its rows without the Order id filter and the banner names Order id

### Requirement: Drill-through write protection
Saving a report whose stored or submitted definition has a drill-through setting SHALL be refused with 409 `unsupported_write_features` unless the client declares the `drillThrough` write feature.

#### Scenario: Old client
- **WHEN** a client that does not declare `drillThrough` saves a report with a drill-through block
- **THEN** the save is refused with 409 `unsupported_write_features` listing `drillThrough`
