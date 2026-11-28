## Purpose

Let the team build reports on a model by dragging fields onto table, chart and crosstab blocks, save them, and open, filter and drill into them.

## ADDED Requirements

### Requirement: Report storage
A report SHALL belong to one model and SHALL hold:
- a name, unique ignoring case;
- an optional description;
- report filters, some of which may be prompts;
- an ordered list of 1 to 20 blocks.

The report SHALL record who created it and who last saved it, with times.

#### Scenario: Duplicate name
- **WHEN** an editor creates a report named "sales" while "Sales" exists
- **THEN** the API answers 409 `name_taken`

### Requirement: Report revisions
Each save SHALL increase the report's revision. A save based on an outdated revision SHALL be rejected with 409 `stale_revision`.

#### Scenario: Concurrent edits
- **WHEN** two editors open revision 3 of a report and both save
- **THEN** the first save makes revision 4, and the second is rejected with 409 `stale_revision`

### Requirement: Report validation
A malformed body SHALL get 400 `bad_request`. Saving SHALL check the definition against the model's current version, but not whether the model can run now. A well-formed save that breaks a rule SHALL get 400 `invalid_report`, with problems naming the field and its block or report filter. The rules are:
- known fields in the right roles;
- unique ids and fields;
- sorts only on shown fields;
- operators and values that fit the field's kind;
- each block type's rules.

#### Scenario: Field removed from the model
- **WHEN** an editor saves a report whose table names a measure the model's current version no longer has
- **THEN** the save is rejected with 400 `invalid_report` and a problem naming that measure and block

### Requirement: Report access by role
Every signed-in user SHALL be able to list reports, open them and run their blocks. Editors and admins SHALL be able to create, edit, rename, duplicate and delete any report. Viewers' write requests SHALL return 403. Write requests SHALL be CSRF-protected like the rest of the API.

#### Scenario: Viewer opens a report
- **WHEN** a viewer opens a report
- **THEN** they see its blocks with data and no Edit, Duplicate or Delete actions, and a save request returns 403

#### Scenario: Duplicate
- **WHEN** an editor duplicates "Sales overview"
- **THEN** a new report "Sales overview (copy)" with the same model and definition exists at revision 1, owned by that editor

### Requirement: Table blocks
A table block SHALL show its columns, dimensions and measures, in the chosen order, sorted by the chosen fields and cut to its top N (1–10,000) when set. When the result was cut by the server's row cap, the block SHALL say so. Numbers SHALL be formatted for reading, and empty values SHALL show as blank.

#### Scenario: Top 5 products
- **WHEN** a table has Product name and Quantity, sorted by Quantity descending, top 5
- **THEN** it shows the 5 products with the highest quantity, highest first

### Requirement: Chart blocks
A chart block SHALL be a column, bar, line or pie chart. It is ready to draw once it has a category dimension and at least one numeric measure, and it may have one series dimension. A pie chart has exactly one measure and no series, and leaves out negative values with a note. A series dimension allows only one measure and no top N.

#### Scenario: Invalid pie
- **WHEN** an editor adds a second measure to a pie chart
- **THEN** the builder refuses and explains that a pie shows one measure

#### Scenario: Sales by year and channel
- **WHEN** a column chart has Year as category, Channel as series and Net amount as measure
- **THEN** it draws one group of columns per year with one column per channel, and a legend naming the channels

### Requirement: Chart display limits
A chart SHALL show at most 100 categories and 12 series and SHALL say when it shows fewer than the data has. A chart SHALL have a legend when it has more than one series, and an accessible text equivalent of its data.

#### Scenario: Too many categories
- **WHEN** a column chart's query returns 150 products
- **THEN** it draws the first 100 and says it is showing 100 of 150

### Requirement: Crosstab blocks
A crosstab block is ready once it has at least one row dimension and one measure. It may also have column dimensions. It SHALL NOT have measure filters.

It SHALL show one row per combination of row values and one column group per combination of column values, with a cell for each measure. It SHALL show at most 200 column combinations and say when it shows fewer. When any of its results was cut by the server's row cap, it SHALL warn that its data is incomplete.

#### Scenario: Category by year
- **WHEN** a crosstab has Category as rows, Year as columns and Quantity as measure
- **THEN** it shows one row per category, one column per year, and each cell equals the query engine's quantity for that category and year

### Requirement: Crosstab totals
Optional row totals, column totals and a grand total SHALL be computed by the query engine at the coarser grain, never by adding up cells, so averages, distinct counts and semi-additive measures total correctly.

#### Scenario: Totals of a distinct count
- **WHEN** a crosstab with row totals shows distinct customers by category and year
- **THEN** each category's total is the number of distinct customers across all years, not the sum of the yearly counts

### Requirement: Incomplete blocks
A block that is not yet ready (an empty table, a chart without a category or measure, a crosstab without rows or measures) SHALL be saveable. It SHALL say what it still needs in the builder, SHALL show "Not set up yet" in the viewer, and SHALL never send a query.

#### Scenario: Chart without a measure
- **WHEN** an editor saves a report whose chart has a category but no measure
- **THEN** the save succeeds, and the viewer shows that block as not set up while the other blocks show data

### Requirement: Filters
Report filters SHALL apply to every block. Block filters SHALL apply to their block only. A filter SHALL use the query engine's operators and semantics. Dimension values offered in the filter editor SHALL come from the model's data through the query API.

#### Scenario: Report filter on every block
- **WHEN** a report filter Category in (Toys) is added
- **THEN** every block re-queries with that filter

### Requirement: Prompts
A report filter MAY be a prompt, with a label, an operator that takes values, an optional default and a required flag. The viewer SHALL show the prompts above the blocks. Each prompt SHALL produce exactly one filter:
- the viewer's answer, if there is one;
- otherwise its default, if it has one;
- otherwise none.

#### Scenario: Required prompt
- **WHEN** a viewer opens a report with a required Year prompt and no default
- **THEN** no block runs until they choose a year, and then every block shows that year's data

### Requirement: Prompt answers
A viewer MAY clear an optional prompt, so it doesn't filter even if it has a default. While a required prompt has neither answer nor default, blocks SHALL not run and SHALL say which prompt needs an answer. Answers SHALL be part of the page URL, so a prompted view can be shared. Answers that don't fit the field's kind or the operator SHALL be ignored with a notice. Answers SHALL never change the saved report.

#### Scenario: Answer replaces the default
- **WHEN** a Year prompt defaults to 2023 and the viewer answers 2024
- **THEN** blocks filter on Year = 2024 only

#### Scenario: Shared answer
- **WHEN** a viewer copies the URL after answering Year = 2024 and another user opens it
- **THEN** that user sees the report with Year 2024 already answered

### Requirement: Drill along hierarchies
In the viewer, a non-empty value of a hierarchy level (not the finest) SHALL be drillable when the next level down is not already in the block. Drilling SHALL replace the level with the next one in that block, filtered to the clicked value, to the row's values of that hierarchy's other levels, and to levels already drilled through. A breadcrumb SHALL show the drill path and SHALL drill back up. Drill state SHALL be per block and per viewer, and SHALL never be saved.

#### Scenario: Year to quarter
- **WHEN** a viewer clicks 2024 in a table grouped by Year from the Date calendar hierarchy
- **THEN** the table shows quarters of 2024, and the breadcrumb "All › 2024" drills back to years

#### Scenario: Ancestor taken from the row
- **WHEN** a table shows Year and Quarter and a viewer clicks Q1 in the 2024 row
- **THEN** the table shows the months of Q1 2024 only, with Year still shown as 2024

### Requirement: Block problems and freshness
A block whose query fails SHALL show the reason in place, without affecting other blocks:
- an invalid or incompatible field, naming the field;
- a model that needs review;
- a source that is not ready;
- a timeout;
- a busy server;
- a result that is too large;
- any other failure, with a generic message and a retry.

The viewer SHALL offer a refresh that bypasses the result cache, and SHALL show when each block's data was computed.

#### Scenario: Incompatible field
- **WHEN** an editor adds a dimension that no join connects to the block's measure
- **THEN** that block shows the query engine's explanation naming the dimension, and the other blocks still show data

### Requirement: Report builder
Editors and admins SHALL be able to build a report on a canvas:
- The model's field tree sits beside the canvas, with dimensions, measures and hierarchies.
- Blocks can be added by type, removed, reordered, retitled and sized (full, half or third width).
- Fields can be reordered and removed within a zone.
- A dimension's sort and the block's top N are set in the block's settings.

#### Scenario: Build a table by dragging
- **WHEN** an editor drags Category and then Net amount onto an empty table block
- **THEN** the block shows net amount by category

### Requirement: Builder feedback
Blocks SHALL re-query shortly after each change in the builder. Leaving the builder with unsaved changes, by link, menu, browser back or forward, reload or closing the tab, SHALL ask for confirmation. The builder SHALL only be reachable by editors and admins. Viewers who open its URL SHALL see a not-authorised message.

#### Scenario: Unsaved changes
- **WHEN** an editor changes a block and navigates to Reports without saving
- **THEN** the builder asks whether to discard the changes

### Requirement: Drop zones
Fields SHALL be dragged from the field tree onto a block's drop zones (columns; category, series and values; rows, columns and values; filters) or onto the report filter bar. Each drop zone SHALL also offer a keyboard-accessible "Add field" menu. Dropping a field onto a zone that doesn't accept it SHALL be refused with an explanation. Dropping a hierarchy SHALL add its top level.

#### Scenario: Measure dropped on rows
- **WHEN** an editor drops a measure on a crosstab's rows
- **THEN** it is not added, and the builder says rows take dimensions

### Requirement: Reports screens
The Reports page SHALL list reports with name, model, last editor and last update time, and SHALL let editors and admins create a report by choosing a name and a model. Opening a report SHALL show the viewer. Editors and admins SHALL see Edit, Duplicate and Delete. Delete SHALL ask for confirmation.

#### Scenario: Create a report
- **WHEN** an editor chooses New report, names it "Sales overview" and picks the Retail model
- **THEN** the builder opens on a report with one empty table block, and the report appears in the list after saving
