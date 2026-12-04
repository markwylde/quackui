# Spec Delta

## MODIFIED Requirements

### Requirement: Column format and alignment
A table column's format SHALL be one of the following, offered according to the column's value kind:
- Automatic, which uses the field's model default when it has one and says so.
- Number, with 0 to 6 decimals and an optional thousands separator.
- Percent, with 0 to 6 decimals, showing 0.125 as 12.5%.
- Currency, with a currency and 0 to 6 decimals.
- Compact, with 0 to 6 decimals.
- Custom, with a number pattern.
- For date columns: Date, Month or Year.

Alignment SHALL be Automatic (numbers right, everything else left), Left, Centre or Right. Header text SHALL be at most 200 characters, and empty header text SHALL mean the field's label.

#### Scenario: Percent format
- **WHEN** an editor sets the Discount pct column to Percent with 1 decimal
- **THEN** a value of 0.125 shows as 12.5%

#### Scenario: Header text cleared
- **WHEN** an editor clears a renamed column's header text
- **THEN** the header shows the field's label, including any aggregation suffix

#### Scenario: Automatic names the model default
- **WHEN** an editor selects a Net amount column whose measure defaults to Currency GBP
- **THEN** the Format choice reads "Automatic (Currency, GBP)"

#### Scenario: Custom pattern with a preview
- **WHEN** an editor chooses Custom and types `#,##0.0,"K"`
- **THEN** Properties previews a sample value in that pattern, and an invalid pattern is shown as a problem and not saved

### Requirement: Properties follow the selection
The Properties pane SHALL start with a breadcrumb of the selection, such as Report › Sales › Brand, and each step SHALL select that level. For the report it SHALL show the report settings. For a block it SHALL show the block settings and the block's role list. For a part it SHALL show only that part's settings:
- A table column SHALL offer header text, width, sort, aggregation where allowed, format and alignment.
- A chart or crosstab part SHALL offer its sort, aggregation where allowed, and format.

#### Scenario: Column properties
- **WHEN** an editor selects a table's List price column
- **THEN** Properties shows Report › <table title> › List price, with header text, width, sort, aggregation, format and alignment for that column

#### Scenario: Breadcrumb up to the block
- **WHEN** a column is selected and the editor clicks the table's name in the breadcrumb
- **THEN** the table is selected and Properties shows its block settings

#### Scenario: Crosstab measure properties
- **WHEN** an editor selects a crosstab's Net amount
- **THEN** Properties shows its sort, aggregation and format

## ADDED Requirements

### Requirement: Crosstab and chart field formats
A crosstab block SHALL let editors set a format for each of its row, column and measure fields, and a chart block for each of its fields, with the same choices as a table column, in Properties. A crosstab SHALL show cells and totals in their measure's effective format and row and column headers in their dimension's. Each change SHALL be one undo step and SHALL not re-query the block. A saved format for a field the block does not show SHALL be ignored and dropped on the next edit.

#### Scenario: Crosstab measure as currency
- **WHEN** an editor sets Net amount in a crosstab to Currency EUR with 0 decimals
- **THEN** its cells and totals read like `€1,235`

#### Scenario: Crosstab date header
- **WHEN** a crosstab's Order date column field is set to Month
- **THEN** its column headers read like `Mar 2024`

### Requirement: Formats in charts
Every chart's tooltips SHALL show each field's value in its effective format. Column, bar, line and pie charts SHALL also use it for data labels and for category and series names. In those charts, when every measure on a value axis shares one effective format, its labels SHALL use it, with Number and Currency shown compact; otherwise they SHALL keep compact numbers. A label format set in chart options SHALL win.

#### Scenario: Currency tooltip
- **WHEN** a column chart's Net amount has the format Currency GBP and the viewer hovers a bar
- **THEN** the tooltip shows the value like `£12,345.00`, and the value axis reads like `£12K`

#### Scenario: Template chart tooltip
- **WHEN** a scatter chart shows Net amount with the format Currency GBP and the viewer hovers a point
- **THEN** the tooltip shows Net amount like `£12,345.00`

#### Scenario: Mixed axis formats
- **WHEN** one value axis shows a Percent measure and a Currency measure
- **THEN** the axis keeps compact numbers and each tooltip uses its measure's format

### Requirement: Formats follow their field
A field's report format SHALL stay with it through reorder, relabel, aggregation change and block duplicate, and through Turn into for every field the new block keeps. Replacing or removing a field, or drilling it to another level, SHALL drop its report format. A format that no longer fits the field's value kind SHALL be shown as Automatic.

#### Scenario: Turn table into crosstab
- **WHEN** a table whose Net amount column is Compact is turned into a crosstab
- **THEN** the crosstab's Net amount cells are Compact

#### Scenario: Aggregation change
- **WHEN** a crosstab's Net amount, set to Currency USD, is switched to Avg
- **THEN** "Net amount (Avg)" still shows Currency USD

#### Scenario: Drill drops the level's format
- **WHEN** a crosstab's Year field set to Year format is drilled to Month
- **THEN** Month shows in its own effective format, not Year

### Requirement: Format write protection
A client that does not declare support for value formats SHALL not be able to save a report that uses a Currency, Compact or Custom format or a crosstab or chart field format, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves over a report with a Currency column
- **THEN** the save is refused with `unsupported_write_features` and the column keeps its format
