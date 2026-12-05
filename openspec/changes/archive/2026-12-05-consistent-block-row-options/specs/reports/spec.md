# Spec Delta

## ADDED Requirements

### Requirement: Rows per page
Table and crosstab blocks SHALL have a Rows per page option: Off, or a number from 10 to 1,000. A block with more rows than its page size SHALL show one page at a time with the range shown, the row count and previous and next controls. With paging Off, or with no more rows than a page, it SHALL show every row in one scrolling list with no page controls. A block saved without the option SHALL page at 250 rows. The option SHALL apply in Editing, in Reading and to kept runs.

#### Scenario: A chosen page size
- **WHEN** a table returning 120 rows has Rows per page set to 50
- **THEN** it shows rows 1–50 of 120 on page 1 of 3, and Next shows rows 51–100

#### Scenario: Paging off
- **WHEN** a crosstab with 600 rows has Rows per page set to Off
- **THEN** all 600 rows are in one scrolling list and there are no page controls

#### Scenario: Saved before the option existed
- **WHEN** a report saved without the option has a crosstab with 600 rows
- **THEN** it shows rows 1–250 of 600 on page 1 of 3

#### Scenario: Out-of-range page size
- **WHEN** a report is saved with a block's rows per page set to 5
- **THEN** the save is refused as invalid

### Requirement: Crosstab max rows
A crosstab block SHALL have an optional Max rows (1–10,000). When set, it SHALL show only its first N row combinations in its sort order, and when that leaves rows out it SHALL say how many it shows and how many there were. Row totals SHALL show for the rows shown. Column totals and the grand total SHALL still cover every row, and when rows were left out the block SHALL say that its totals cover all rows. New crosstabs SHALL have no Max rows.

#### Scenario: First 10 customers
- **WHEN** a crosstab of Email by Country with 22,050 emails has Max rows 10
- **THEN** it shows the first 10 emails in its sort order, says it is showing the first 10 of 22,050 rows, and shows no page controls

#### Scenario: Totals of a cut crosstab
- **WHEN** a crosstab with a grand total and 40 categories has Max rows 5
- **THEN** the grand total equals the query engine's total over all 40 categories, and the block says its totals cover all rows

#### Scenario: Max rows above the row count
- **WHEN** a crosstab with 8 categories has Max rows 50
- **THEN** it shows all 8 rows and no note about rows left out

### Requirement: Row options in Properties
The Properties pane SHALL offer Max rows and Rows per page, in that order and with the same controls, for a selected table and for a selected crosstab. Clearing Max rows SHALL show all rows up to the server's row cap. A chart SHALL offer Max rows only.

#### Scenario: The same options on both
- **WHEN** an editor selects a table and then a crosstab
- **THEN** each shows a Max rows field and a Rows per page choice of Off or a page size

#### Scenario: Changing the page size
- **WHEN** an editor sets a crosstab's Rows per page to 100 and saves
- **THEN** the crosstab pages at 100 rows in Editing and in Reading, and the change is one undo step

## MODIFIED Requirements

### Requirement: Table blocks
A table block SHALL show its columns, dimensions and measures, in the chosen order, sorted by the chosen fields and cut to its top N (1–10,000) when set. New table blocks SHALL default to a top N of 250, which the editor MAY change or clear to show all rows up to the server's row cap. When the result was cut by its limit or the server's row cap, the block SHALL say so. Tables SHALL page their rows as their Rows per page option says (see Rows per page). Numbers SHALL be formatted for reading, and empty values SHALL show as blank. A column's header text, width, format and alignment, when set, SHALL be used in Editing and in Reading. Columns without a width SHALL size to fit. When the columns are wider than the block, the table SHALL scroll sideways.

#### Scenario: Top 5 products
- **WHEN** a table has Product name and Quantity, sorted by Quantity descending, top 5
- **THEN** it shows the 5 products with the highest quantity, highest first

#### Scenario: Column settings in Reading
- **WHEN** an editor renames the List price header to "Price", sets it to 140px wide with 2 decimals, saves, and opens Reading
- **THEN** the table's header reads "Price", the column is 140px wide, and 61.9 shows as 61.90

### Requirement: Turn into keeps fields
Turning a block into another type SHALL keep every field the new type can hold:
- Dimensions become rows, or the category and then the series.
- Measures become values.
- Sorts on fields that are no longer shown are dropped.
- Max rows carries over to a table, a crosstab, or a chart without a series.
- Rows per page carries over between a table and a crosstab.

When a field, filter or top N can't be kept, the builder SHALL say what was left out.

#### Scenario: Chart to pie loses a measure
- **WHEN** an editor turns a column chart with Quantity and Net amount into a pie
- **THEN** the pie shows Quantity, and the builder says Net amount was left out

#### Scenario: Table to crosstab keeps its row options
- **WHEN** an editor turns a table with Max rows 20 and Rows per page 10 into a crosstab
- **THEN** the crosstab has Max rows 20 and Rows per page 10, and nothing is reported as left out
