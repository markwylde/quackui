# reports Specification

## Purpose
Let the team build reports on a model by dragging fields onto table, chart and crosstab blocks, save them, and open, filter and drill into them.

## Requirements

### Requirement: Report storage
A report SHALL belong to one model and one folder and SHALL hold:
- a name, unique ignoring case among the reports on the same model in its folder;
- an optional description;
- report filters, some of which may be prompts;
- a layout (free-form with snapping on or off, or grid);
- 1 to 10 ordered tabs, holding 0 to 60 blocks in all, each block on one tab with a position and size.

A table block SHALL store each column as a field with optional header text, width, format and alignment. The report SHALL record who created it and who last saved it, with times. A definition without layout, from before layouts existed, SHALL be read as a free-form layout that flows its blocks in order using their old widths. A table whose columns were saved as plain field ids SHALL be read as columns with no settings. A definition without tabs SHALL be read as one tab holding all its blocks.

#### Scenario: Duplicate name
- **WHEN** an editor creates a report named "sales" in a folder that already holds "Sales" on the same model
- **THEN** the API answers 409 `name_taken`

#### Scenario: Same name on a model the editor can't use
- **WHEN** a folder holds "Salaries" on a model an editor may not use, and that editor creates "Salaries" there on another model
- **THEN** the report is created, revealing nothing about the hidden one

#### Scenario: Move onto a taken name
- **WHEN** an editor moves "Sales" into a folder that already holds "sales" on the same model
- **THEN** the API answers 409 `name_taken` and the report stays where it was

#### Scenario: Report saved before layouts
- **WHEN** a report saved with a full-width table and two half-width charts is opened
- **THEN** the table spans the page and the two charts sit side by side below it, and the next save stores their positions

#### Scenario: Table saved before column settings
- **WHEN** a report whose table stored its columns as the field ids of Brand and List price is opened
- **THEN** the table shows Brand and List price with default headers, widths, formats and alignment, and the next save stores them as columns

#### Scenario: Report saved before tabs
- **WHEN** a report saved before tabs existed is opened
- **THEN** it shows one tab with the same blocks in the same places

### Requirement: Report revisions
Each save SHALL increase the report's revision. A save based on an outdated revision SHALL be rejected with 409 `stale_revision`. Each revision SHALL be kept, within the retention limit, as `report-versions` describes.

#### Scenario: Concurrent edits
- **WHEN** two editors open revision 3 of a report and both save
- **THEN** the first save makes revision 4, and the second is rejected with 409 `stale_revision`

#### Scenario: Earlier revision kept
- **WHEN** an editor saves revision 3 of a report
- **THEN** revision 3 can still be read from the report's history

### Requirement: Report validation
A malformed body SHALL get 400 `bad_request`. Saving SHALL check the definition against the model's current version, but not whether the model can run now. A well-formed save that breaks a rule SHALL get 400 `invalid_report`, with problems naming the field and its block or report filter. The rules are:
- known fields in the right roles;
- unique ids and fields;
- sorts only on shown fields;
- operators and values that fit the field's kind;
- each block type's rules;
- each block's position and size within the page for the report's layout.

#### Scenario: Field removed from the model
- **WHEN** an editor saves a report whose table names a measure the model's current version no longer has
- **THEN** the save is rejected with 400 `invalid_report` and a problem naming that measure and block

#### Scenario: Block off the page
- **WHEN** a free-form report is saved with a block at x 1100 and width 200
- **THEN** the save is rejected with 400 `invalid_report` and a `layout_bounds` problem naming the block

### Requirement: Report access by role
Users SHALL list, open and run only reports they can view. Creating, editing, renaming, duplicating, moving and deleting SHALL follow the effective report permissions of `access-control`. Viewers' writes SHALL return 403 for any report id. For others, writing a visible report without edit SHALL return 403, and requests for a hidden report SHALL return 404. A report created without a folder SHALL go to the creator's My reports. Writes SHALL be CSRF-protected.

#### Scenario: Viewer opens a report
- **WHEN** a viewer opens a report they can view
- **THEN** they see its blocks with data and no Edit, Duplicate or Delete actions, and a save request returns 403

#### Scenario: Duplicate
- **WHEN** an editor with edit on its folder duplicates "Sales overview" into that folder
- **THEN** a new report "Sales overview (copy)" with the same model and definition exists at revision 1, owned by that editor

### Requirement: Table blocks
A table block SHALL show its columns, dimensions and measures, in the chosen order, sorted by the chosen fields and cut to its top N (1–10,000) when set. New table blocks SHALL default to a top N of 250, which the editor MAY change or clear to show all rows up to the server's row cap. When the result was cut by its limit or the server's row cap, the block SHALL say so. Tables with more than 250 returned rows SHALL paginate in the UI so large results stay responsive. Numbers SHALL be formatted for reading, and empty values SHALL show as blank. A column's header text, width, format and alignment, when set, SHALL be used in Editing and in Reading. Columns without a width SHALL size to fit. When the columns are wider than the block, the table SHALL scroll sideways.

#### Scenario: Top 5 products
- **WHEN** a table has Product name and Quantity, sorted by Quantity descending, top 5
- **THEN** it shows the 5 products with the highest quantity, highest first

#### Scenario: Column settings in Reading
- **WHEN** an editor renames the List price header to "Price", sets it to 140px wide with 2 decimals, saves, and opens Reading
- **THEN** the table's header reads "Price", the column is 140px wide, and 61.9 shows as 61.90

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
Editors and admins SHALL build a report in the report document's Editing mode:
- The model's field tree sits in the left pane (Fields), the page in the document, and the properties of the selection in the right pane (Properties).
- Dropping a field on empty canvas space SHALL create a table holding that field at the drop point.
- Blocks SHALL be selected by clicking, then moved and resized on the canvas, removed, duplicated, retitled, and brought to the front or sent to the back.
- Blocks SHALL show only their title row and their data; there SHALL be no field strip above the data.
- A table's columns SHALL be added, replaced, reordered, resized and removed on the table itself.
- Sort, top N, totals, chart type, block filters, and position and size SHALL be set in the Properties pane, and the selected block's common commands SHALL also be on its contextual ribbon tab.
- Insert SHALL add a table, chart or crosstab, and Layout SHALL switch free-form or grid and snapping.

#### Scenario: Build a table by dragging
- **WHEN** an editor drags Category from the Fields pane onto empty canvas space, then drags Net amount onto that table to the right of Category
- **THEN** a table appears where Category was dropped and shows net amount by category

#### Scenario: Move a block
- **WHEN** an editor drags a selected block's frame 100px to the right on a snapped free-form page
- **THEN** the block moves to the nearest 8px grid position, and Reading shows it there after saving

#### Scenario: Insert from the ribbon
- **WHEN** an editor chooses Insert › Crosstab
- **THEN** an empty crosstab is added, selected and marked not set up yet, and the Crosstab tools tab is shown

#### Scenario: No field strip
- **WHEN** an editor selects a table with Brand, List price and Subcategory
- **THEN** the block shows its title row and the table, and no row of field chips

### Requirement: Builder feedback
Blocks SHALL re-query shortly after each change in Editing. Leaving Editing with unsaved changes SHALL go through the app's unsaved changes guard. Editing SHALL only be reachable by editors and admins. Viewers who open its URL SHALL see a not-authorised message.

#### Scenario: Unsaved changes
- **WHEN** an editor changes a block and chooses Reading without saving
- **THEN** the app asks Save, Don't save or Cancel

#### Scenario: Opening File keeps changes
- **WHEN** an editor changes a block, opens File › Reports and comes back
- **THEN** the change is still there and nothing asked to save

### Requirement: Drop zones
In the builder, fields SHALL be dropped directly onto a block's parts:
- **Table:** over a column's left or right third, a thick insertion bar SHALL span the table's full height at that edge, and the drop SHALL insert a column there. Over a column's middle third, the drop SHALL replace that column, and the marker SHALL say "Replace <column>". An empty table SHALL take the field as its first column.
- **Chart:** dropping on the axis or legend SHALL set that role, replacing any field already there. Dropping on the plot area SHALL add a value. A dimension dropped on the plot SHALL go to the axis, or else to the legend.
- **Crosstab:** dropping on the row-header band or the column-header band SHALL insert a field there at the marked position, with the same thick insertion bar. Dropping on the data area SHALL add a value. A dimension dropped on the data area SHALL go to the rows.

A field that doesn't fit where it is dropped SHALL be refused with an explanation shown at the pointer while dragging. Dropping a hierarchy SHALL add its top level. When a block is selected, the Properties pane SHALL list each of its roles' fields, which can be reordered and removed, with a keyboard-accessible "Add field" menu. Fields SHALL also be droppable on the report filter bar and on a block's filters.

#### Scenario: Measure dropped on rows
- **WHEN** an editor drags a measure over a crosstab's row-header band
- **THEN** the drop is refused, and the builder says rows take dimensions

#### Scenario: Insert a column between two others
- **WHEN** an editor drops Year onto a table showing Category and Net amount, on the right edge of Category
- **THEN** a full-height bar marks the gap while dragging, and the table's columns become Category, Year, Net amount

#### Scenario: Replace a column
- **WHEN** an editor drops Brand on the middle of a table's Subcategory column
- **THEN** the marker says "Replace Subcategory" while dragging, and Brand takes Subcategory's place, keeping its width and alignment but not its header text or format

#### Scenario: Replace a chart's axis
- **WHEN** an editor drops Month on the axis of a column chart whose axis is Year
- **THEN** the chart's axis becomes Month

### Requirement: Reports screens
File › Reports SHALL list reports with name, model, last editor and last update time, filterable by model, with a preview of the selected report. File › New SHALL let users who can edit a folder create a report by choosing a name, model and folder. Opening a report SHALL open its document in Reading, which lays out blocks as saved. Edit (Editing), Duplicate and Delete SHALL appear only when permitted. Delete SHALL ask for confirmation. A report with no blocks SHALL say so in Reading.

#### Scenario: Create a report
- **WHEN** an editor chooses File › New, names a report "Sales overview" and picks the Retail model and a folder
- **THEN** its document opens in Editing on an empty canvas that invites dragging a field onto it, and the report appears in that folder after saving

### Requirement: Report layouts
Each report SHALL use one of these layouts, chosen in the builder:
- **Free-form** (the default for new reports): blocks sit anywhere on a fixed-width page and may overlap. Positions and sizes snap to an 8px grid, with guides when edges or centres line up with another block. Snapping can be switched off.
- **Grid**: blocks sit on a 12-column grid. On narrow screens they reflow in reading order.

Switching layout SHALL convert every block's position and size, keeping the arrangement.

#### Scenario: Switch to grid
- **WHEN** an editor switches a free-form report with two side-by-side blocks to grid
- **THEN** a block at x 0 and 552px wide occupies columns 1–6 and a block at x 568 occupies columns 7–12, side by side

#### Scenario: Snapping off
- **WHEN** an editor turns snapping off and moves a block by 3px with the mouse
- **THEN** the block moves by 3px

### Requirement: Grid layout keeps blocks apart
In grid mode, blocks SHALL never overlap. A block that would overlap another after a move, resize or layout switch SHALL move down below it.

#### Scenario: Resize into a neighbour
- **WHEN** an editor widens a grid block at columns 1–6 to columns 1–8 while another block sits at columns 7–12 in the same rows
- **THEN** the other block moves down below the widened one

### Requirement: Layout on narrow screens
A free-form report SHALL keep its layout at every width. When its page is wider than the space available, the viewer SHALL scale the page down to fit, to no less than half size, and SHALL scroll sideways below that. It SHALL never scale up. While scaled, an Actual size control SHALL show the page at 100% with sideways scrolling, and Fit SHALL return to the scaled view. A grid report SHALL stack its blocks in reading order (top to bottom, then left to right) below 768px wide.

#### Scenario: Free-form on a phone
- **WHEN** a viewer opens a free-form report with two side-by-side blocks in a 400px-wide window
- **THEN** both blocks stay side by side at half size, and the page scrolls sideways

#### Scenario: Free-form on a small laptop
- **WHEN** the same report is shown in an 896px-wide space
- **THEN** the page is drawn at 80% so it fits without scrolling

#### Scenario: Actual size
- **WHEN** a viewer on a 400px-wide screen chooses Actual size
- **THEN** the page is shown at 100%, scrolls sideways, and drilling a value works

#### Scenario: Phone
- **WHEN** a viewer opens a grid report with two side-by-side blocks in a 400px-wide window
- **THEN** the left block shows above the right one, each the full width

### Requirement: Turn into
An editor SHALL be able to turn a block into a table, a crosstab, or a column, bar, line or pie chart, from its context menu or the properties panel. The block SHALL keep its title, position, size, and the filters and settings the new type allows. The change can be undone. KPI blocks SHALL NOT offer Turn into, and no block SHALL turn into a KPI.

#### Scenario: Table to column chart
- **WHEN** an editor turns a table of Category, Year and Net amount into a column chart
- **THEN** the chart has Category as its axis, Year as its series and Net amount as its value

#### Scenario: KPI has no Turn into
- **WHEN** an editor opens a KPI block's context menu
- **THEN** it offers no Turn into

### Requirement: Turn into keeps fields
Turning a block into another type SHALL keep every field the new type can hold:
- Dimensions become rows, or the category and then the series.
- Measures become values.
- Sorts on fields that are no longer shown are dropped.

When a field, filter or top N can't be kept, the builder SHALL say what was left out.

#### Scenario: Chart to pie loses a measure
- **WHEN** an editor turns a column chart with Quantity and Net amount into a pie
- **THEN** the pie shows Quantity, and the builder says Net amount was left out

### Requirement: Block count limits
A tab SHALL hold at most 20 blocks and a report at most 60, counting text and image blocks. Adding, duplicating, pasting, moving or drop-creating a block beyond either limit SHALL be refused with an explanation and change nothing. Removing a tab's last block SHALL leave an empty canvas.

#### Scenario: Twenty-first block
- **WHEN** an editor drags a field onto empty canvas space on a tab with 20 blocks
- **THEN** no block is created, and the builder says a tab holds at most 20 blocks

#### Scenario: Sixty-first block
- **WHEN** a report has 60 blocks and an editor adds one on a tab with fewer than 20
- **THEN** it is refused, and the builder says a report holds at most 60 blocks

#### Scenario: Paste onto a full tab
- **WHEN** an editor presses Ctrl+V on a tab with 20 blocks
- **THEN** nothing is added, and the builder says a tab holds at most 20 blocks

### Requirement: Undo history
The builder SHALL keep an undo history of the report's edits, including its name and description (at least 100 steps). It SHALL offer Undo and Redo buttons and Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z. One mouse move or resize SHALL be one step. Edits that change nothing or are refused SHALL add no step.

#### Scenario: Undo a move
- **WHEN** an editor drags a block to a new place and presses Ctrl+Z
- **THEN** the block is back where it was

### Requirement: Builder editing keys
With a block selected in the builder and no part selected:
- Delete or Backspace SHALL remove it.
- Arrow keys SHALL move it by one grid step, or by 1px with snapping off; Shift moves 10 times as far.
- Escape SHALL clear the selection.
- Ctrl/Cmd+C SHALL copy it and Ctrl/Cmd+X SHALL cut it.

With a part selected:
- Delete or Backspace SHALL remove that field from the block.
- Left and Right SHALL select the previous or next part of the same kind.
- Alt+Left and Alt+Right SHALL move a table column or crosstab field one place.
- Escape SHALL select the block.
- Ctrl/Cmd+C and Ctrl/Cmd+X SHALL copy or cut the whole block.

With the builder showing, Ctrl/Cmd+V SHALL paste the copied block onto the active tab.

Keys typed into inputs SHALL not trigger these shortcuts, and Ctrl/Cmd+C SHALL copy selected text rather than the block when text is selected.

#### Scenario: Undo a removal
- **WHEN** an editor selects a chart, presses Delete, then presses Ctrl+Z
- **THEN** the chart is back in the same place with the same fields

#### Scenario: Remove a selected column
- **WHEN** an editor selects the List price column of a table and presses Delete
- **THEN** the column is removed, the table stays selected, and Ctrl+Z restores the column with its settings

#### Scenario: Escape climbs the selection
- **WHEN** an editor has a table column selected and presses Escape twice
- **THEN** the first press selects the table, and the second clears the selection

#### Scenario: Copy keys leave inputs alone
- **WHEN** an editor selects text in a block's title field and presses Ctrl+C then Ctrl+V
- **THEN** the text is copied and pasted in the field, and no block is copied or pasted

#### Scenario: Copy selected table text
- **WHEN** an editor selects text inside a table's cells on the canvas and presses Ctrl+C
- **THEN** the text is copied and the block clipboard is unchanged

### Requirement: Measure aggregation in reports
In the report editor every measure in a block SHALL show its aggregation. An editor SHALL be able to change it in the Properties pane when that measure's column or part is selected, in the block's role list, or in the block's context menu. Only aggregations the query engine accepts for that measure SHALL be offered. The viewer and runs SHALL show the overridden label.

#### Scenario: Choose an aggregation after dropping
- **WHEN** an editor drops Net amount onto a table, clicks its column and chooses Average in Properties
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

### Requirement: Report document in Reading
Reading SHALL show the report's prompts in a bar above the page (answer, Apply, Reset to default), the page as saved, and the report's model, revision and last save. Run now, Refresh data, Schedules and, for editors and admins, Edit, Duplicate and Delete SHALL be on the Home tab. Refresh data SHALL re-query without keeping a run.

#### Scenario: Same layout in both modes
- **WHEN** an editor saves a report with three blocks and switches to Reading
- **THEN** Reading shows the same three blocks in the same places

#### Scenario: Refresh keeps nothing
- **WHEN** a user chooses Refresh data
- **THEN** the blocks re-query and no new run is listed in History

### Requirement: Dimension aggregation in reports
In the report editor, a dimension in a role that accepts measures SHALL offer an aggregation control in the Properties pane when its column or part is selected, in the block's role list, and in the block's context menu. The control SHALL offer None (each value) plus the aggregations the query engine accepts for that dimension. Choosing one SHALL store `<dimensionId>~<aggregation>` in place of the dimension. Choosing None SHALL store the plain dimension id again. Where a role accepts only measures, None SHALL not be offered. The change SHALL keep the field's position and SHALL be one undo step.

#### Scenario: Sum list price by brand
- **WHEN** an editor has Brand and List price in a table and chooses Sum on List price
- **THEN** the column reads "List price (Sum)" and the table shows one row per brand

#### Scenario: Back to each value
- **WHEN** the editor chooses None on "List price (Sum)"
- **THEN** the column reads "List price" and lists each price again

#### Scenario: Dropped onto values
- **WHEN** an editor drops List price onto a chart's plot area
- **THEN** the chart shows "List price (Sum)"; a text dimension such as Brand shows "Brand (Count distinct)"

### Requirement: Part selection
In Editing, the selection SHALL be the report, a block, or a part of a block. Parts are:
- a table's columns;
- a chart's axis, legend and each value series;
- a crosstab's row fields, column fields and values.

Clicking an unselected block SHALL select the block. Clicking a part inside the selected block SHALL select that part. The selected part SHALL be highlighted, and for a table column the highlight covers the whole column.

#### Scenario: Two clicks to a column
- **WHEN** an editor clicks the List price header of an unselected table, then clicks it again
- **THEN** the first click selects the table, and the second selects the List price column and highlights it top to bottom

#### Scenario: Select a chart's legend
- **WHEN** an editor clicks the legend of a selected column chart that has Channel as its series
- **THEN** the legend is selected and Properties shows the Channel legend settings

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

### Requirement: Column reorder and resize
In Editing, an editor SHALL be able to:
- drag a selected table's column header to a new place, with the same full-height insertion bar as a field drop;
- drag a column header's right edge to set the column's width, from 40px to 1,000px;
- double-click that edge to clear the width so the column fits its content;
- drag a header outside the table to remove the column.

Each completed drag SHALL be one undo step.

#### Scenario: Reorder by dragging a header
- **WHEN** an editor drags the Subcategory header of a table showing Brand, List price, Subcategory to the left edge of List price
- **THEN** the columns become Brand, Subcategory, List price

#### Scenario: Resize then undo
- **WHEN** an editor drags the right edge of the Brand header 60px to the right, then presses Ctrl+Z
- **THEN** Brand is 60px wider after the drag and back to its previous width after Undo

#### Scenario: Drag a header off the table
- **WHEN** an editor drags the List price header onto empty canvas space and releases
- **THEN** the List price column is removed from the table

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

### Requirement: Outline tree
In Editing, the Outline pane SHALL show the report's blocks as a tree whose children are each block's parts, in display order. It SHALL stay in sync with the selection both ways. It SHALL be the keyboard path to part editing:
- Up and Down move through the tree;
- Left and Right collapse and expand;
- Enter selects;
- Delete removes the selected block or part;
- Alt+Up and Alt+Down reorder a table column or crosstab field.

#### Scenario: Outline follows the canvas
- **WHEN** an editor selects the Brand column on the canvas
- **THEN** the Outline expands that table and highlights Brand

#### Scenario: Reorder from the keyboard
- **WHEN** an editor focuses Subcategory under a table in the Outline and presses Alt+Up
- **THEN** Subcategory moves one place left in the table and stays selected

### Requirement: Report time zone
A report SHALL have a time zone for resolving periods, set by an editor in report properties. New reports SHALL default to the editor's browser zone; reports saved without one SHALL use UTC. Every viewer SHALL get the same dates regardless of their own zone. Reading, previews, Refresh Data and manual runs SHALL use it.

#### Scenario: Viewer in another zone
- **WHEN** a London report with a today filter is viewed from Tokyo
- **THEN** it uses today's date in London

### Requirement: Period filters in reports
Report and block filter editors SHALL offer "In period" for date fields, with a choice of period, N where needed, and a preview of the dates it means now. Report validation SHALL reject invalid periods. Filter summaries SHALL name the period, and Reading SHALL show the resolved dates and time zone.

#### Scenario: Last 30 days
- **WHEN** an editor adds "Order date in last 30 days" and a viewer opens the report the next day
- **THEN** the data covers the window ending that day, without any edit to the report

### Requirement: Period prompts
A prompt MAY use In period, with an optional default period. A viewer SHALL be able to answer with any relative period or a fixed date range. A relative answer SHALL stay relative in the page URL. Invalid period answers SHALL be ignored with a notice.

#### Scenario: Shared relative answer
- **WHEN** a viewer answers "previous month", shares the URL, and it is opened a month later
- **THEN** it shows the month before the date of opening

### Requirement: Consistent dates on screen
Blocks refreshed together SHALL use the same resolved dates. A report view SHALL never show blocks that resolved one period to different dates, however they were loaded, drilled or retried. When a new result would disagree, all loaded blocks SHALL be recalculated and replaced together. If that fails, the previous results and dates SHALL stay, with an error and a retry. The shown dates SHALL always be those of the data on screen.

#### Scenario: Open overnight
- **WHEN** a report loaded at 23:55 is still on screen at 00:05
- **THEN** it still states the earlier dates, and Refresh Data updates data and dates together

#### Scenario: Drill after midnight
- **WHEN** a viewer drills a block after midnight in a view loaded before it
- **THEN** every loaded block moves to the new dates together with the drilled block

#### Scenario: Recalculation fails
- **WHEN** that recalculation fails
- **THEN** the earlier results and dates remain, with an error and a retry

### Requirement: Period write protection
A client that does not declare support for relative dates SHALL not be able to save a report that uses them, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged. Reports without them SHALL save as before.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves a report that has a period filter
- **THEN** the save is refused with `unsupported_write_features` and the filter remains

### Requirement: Browsing report folders
File › Reports SHALL show the folders the user can see, including My reports, and list the selected folder's viewable reports. Searching SHALL cover all viewable reports and show each one's folder. Move SHALL appear only when permitted.

#### Scenario: Search across folders
- **WHEN** a user searches for a report that is in a subfolder
- **THEN** it is listed with its folder, and reports they cannot view are not

### Requirement: Report calculations
Editors and admins SHALL be able to create, edit and delete a report's own calculations, which MAY reference model fields, model calculations and other calculations in that report. They SHALL be saved with the report, copied on duplicate, kept in run snapshots and visible only within that report. Labels SHALL be unique in the report and differ from model field labels, ignoring case. Reports saved without calculations SHALL stay valid.

#### Scenario: Margin percentage
- **WHEN** an editor creates "Margin %" as `[Margin] / [Net amount]` and drops it on a table by Category
- **THEN** the table shows each category's margin percentage, and Reading shows the same after saving

### Requirement: Calculations behave as fields
A calculation SHALL be usable wherever a field of its role and type is, including blocks, filters, prompts and their value lists, sorts, column settings, chart bindings and runs. A numeric dimension calculation SHALL offer numeric dimension aggregations. A measure calculation SHALL offer no aggregation choice and SHALL be non-additive.

#### Scenario: Filter by a price band
- **WHEN** a report filter is Price band in (Premium)
- **THEN** every block that can reach its base table counts only premium rows

#### Scenario: Prompt value list
- **WHEN** a prompt on the report calculation Price band opens its values, in Reading or the schedule dialog
- **THEN** the calculation's values are listed

#### Scenario: Tree weight
- **WHEN** an editor binds Margin % to a treemap's leaf weight
- **THEN** it is refused as not additive

### Requirement: Calculation editor
The editor SHALL let authors insert fields and functions by pointer or keyboard, and SHALL show the result type or problems with their position as they type. It SHALL not save an invalid calculation to the draft. Creating, editing and deleting a calculation SHALL each be one undo step.

#### Scenario: Live error
- **WHEN** an editor types `[Margin] /`
- **THEN** the editor says an expression is expected at the end, and OK is unavailable

### Requirement: Safe changes to report calculations
Deleting a calculation, or changing its role or result type, while the report uses it SHALL be refused with a list of the uses. A report save SHALL validate all its calculations against the model's current version and report problems naming each. A client that does not declare support for calculations SHALL not be able to save a report that uses them; the API SHALL answer 409 `unsupported_write_features`.

#### Scenario: Delete one in use
- **WHEN** an editor deletes a calculation used by a chart and a filter
- **THEN** it stays, and the message names both uses

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves a report that has calculations
- **THEN** the save is rejected asking the user to reload, and the report is unchanged

### Requirement: Blocks stack as whole objects
Every block SHALL be drawn as one layer. Where blocks overlap, they SHALL be drawn in the report's block order, the last in front. No part of a block, including a fixed table or crosstab header, SHALL appear above a block in front of it. This SHALL hold in Editing, Reading and report runs, including in sections. The floating message shown while a field or header is dragged SHALL stay above all blocks; highlights that mark a place in a block SHALL stay on that block's layer.

#### Scenario: Overlapping tables
- **WHEN** a table with fixed headers is partly covered by another block on a free-form page
- **THEN** its header is hidden wherever the other block covers it, as its rows are, in Editing and Reading

#### Scenario: Changing the order
- **WHEN** an editor sends the covering block to the back, or brings the covered one to the front
- **THEN** the whole of the other block, header and rows, is drawn over it

#### Scenario: Scrolled header
- **WHEN** a table with fixed headers is scrolled inside its block
- **THEN** its header stays above its own rows

#### Scenario: Drag message over overlapping blocks
- **WHEN** a field that can't be dropped is dragged over a block that another block partly covers, or a header is dragged off its table over another block
- **THEN** the floating message is drawn above both blocks

### Requirement: Chart layout while editing
On the editable canvas, showing or hiding a chart's role buttons SHALL NOT change the size, position or scroll offset of its plot or data table. This covers selecting and deselecting the chart, and starting, moving and cancelling a field drag.

#### Scenario: Select and deselect a chart
- **WHEN** an editor selects a column or doughnut chart that has data, then deselects it
- **THEN** its role buttons appear over the top of the chart and go again, and the plot keeps its size and position throughout

#### Scenario: Drag a field
- **WHEN** an editor drags a field over a chart and cancels the drag
- **THEN** the chart shows its role buttons during the drag, and its plot and bindings are unchanged

### Requirement: Chart role buttons
The role buttons SHALL be drawn in one row over the top of the chart within its block, SHALL stay in place when the block's content scrolls, SHALL be readable over the plot, and SHALL not be drawn over a block in front. Except on the buttons and the role chooser's message, the chart SHALL still take clicks and drops under the existing drop rules. A chart's message in place of its plot SHALL not be covered. Reading SHALL show no role buttons.

#### Scenario: Drop on a role button
- **WHEN** an editor drops a field on a role button that accepts it
- **THEN** the field is bound to that role, and the marker was drawn on that button while dragging

#### Scenario: Incompatible role button
- **WHEN** an editor drags a field over a role button that doesn't accept it
- **THEN** the drop is refused with the reason at the pointer

#### Scenario: Scrolled chart data
- **WHEN** a selected chart shows its data table and the editor scrolls the block
- **THEN** the role buttons stay at the top of the chart

#### Scenario: Narrow chart with many roles
- **WHEN** an editor selects a chart too narrow for its role labels
- **THEN** the buttons stay in one row within the block, with shortened labels, and the plot keeps its size

#### Scenario: Plot below the buttons
- **WHEN** an editor drops a measure on the plot of a selected column chart, below its role buttons
- **THEN** the measure is added as a value

#### Scenario: Chart still needing fields
- **WHEN** an editor inserts a chart, which is selected and has no fields
- **THEN** the message saying which fields it needs is below the role buttons, and stays there when the chart is deselected

### Requirement: Chart legibility in the dark theme
On a dark surface, every chart SHALL draw the text it adds outside its marks, including legends, labels, axes, scales and tooltips, at 4.5:1 or more, and its axis lines and categorical marks at 3:1 or more. Gridlines and mark separators SHALL recede into the surface. This SHALL hold for every template and preset, including Legacy. Explicit author settings SHALL take precedence.

#### Scenario: Low end of a colour ramp
- **WHEN** a heatmap or map cell in a named preset takes a ramp colour below 3:1 on the dark surface
- **THEN** the cell has an outline of at least 3:1 against the surface and a labelled scale is shown

#### Scenario: Legacy funnel
- **WHEN** a reader views a Legacy funnel chart with a legend in the dark theme
- **THEN** its labels and legend are light on the dark surface, without a white halo, and its slices have no white border

#### Scenario: Switch theme with a chart open
- **WHEN** a reader switches between light and dark with a chart open, a legend entry turned off and the chart zoomed
- **THEN** the chart redraws in the new appearance, that entry stays off and the zoom range stays

#### Scenario: Authored colour
- **WHEN** an author has set a chart's legend text colour
- **THEN** that colour is used on light and dark surfaces

#### Scenario: Past run
- **WHEN** a reader in the dark theme opens a run recorded before this requirement
- **THEN** its charts use the dark appearance, and its data, layout and authored settings are unchanged

#### Scenario: Print from dark
- **WHEN** a reader in the dark theme prints a report or downloads its PDF
- **THEN** its charts are drawn in their light appearance

### Requirement: Chart surface matches the app
On a dark surface, a chart in a named preset SHALL be drawn on the same ground as the block that holds it. Named presets SHALL keep their categorical, sequential and diverging colours.

#### Scenario: Harbour chart in dark
- **WHEN** a reader views a Harbour chart in the dark theme
- **THEN** its ground matches the block around it and its series keep their Harbour dark colours

### Requirement: Labels inside chart marks
On a dark surface, labels a chart draws inside its marks by default SHALL have at least 4.5:1 contrast against a mark of any shipped colour, or against an outline drawn around the label, in every preset. Labels that run past their mark SHALL stay legible on the surface.

#### Scenario: Treemap labels
- **WHEN** a reader views a treemap in the dark theme with a shipped preset
- **THEN** each tile's label has at least 4.5:1 contrast against that tile

#### Scenario: Narrow sunburst slice
- **WHEN** a sunburst label is longer than its slice and runs onto the dark surface
- **THEN** the label is legible on the slice and on the surface

### Requirement: Legacy colours on a dark surface
Legacy SHALL keep its colour order on every surface. On a dark surface each Legacy colour below 4.5:1 SHALL be replaced by a lighter colour of the same hue family that reaches 4.5:1; the others SHALL not change. On a light surface and on paper Legacy SHALL not change.

#### Scenario: Layout unchanged
- **WHEN** a reader switches a Legacy chart between light and dark
- **THEN** its legend position, spacing, colour assignment and patterns are the same in both

#### Scenario: Eighth series
- **WHEN** a reader views a Legacy chart with twelve series in the dark theme
- **THEN** the eighth series is a mid blue, distinguishable from the second and fifth, and it is dark blue in the light theme

### Requirement: Exact number values in report filters
Report filters, block filters, prompt defaults and prompt answers on number fields SHALL accept the number strings the query engine accepts and keep them unchanged. The filter and prompt inputs SHALL keep all the digits of a typed plain decimal of more than 15 significant digits. Drill SHALL filter by the values exactly as the result returned them.

#### Scenario: Large id typed into a filter
- **WHEN** a user filters a number dimension equal to 9007199254740993 in the filter editor
- **THEN** the filter keeps 9007199254740993, also when reopened, and blocks show only that value

#### Scenario: Shared large answer
- **WHEN** a viewer answers a number prompt with 9007199254740993 and another user opens the URL
- **THEN** that user sees the report filtered by 9007199254740993 exactly

#### Scenario: Drilling into a large integer
- **WHEN** a viewer drills into 9007199254740993 of a number level
- **THEN** the block shows the next level for 9007199254740993 only

### Requirement: Block memory limit problem
A block whose query reached its memory limit SHALL say so in place, naming the limit, without affecting other blocks. Unlike other failures not listed under Block problems and freshness, it SHALL NOT offer a retry.

#### Scenario: Memory limit reached
- **WHEN** one block's query reaches its memory limit and the report's other queries work
- **THEN** that block says the query needs more memory than the limit, naming it, and the other blocks show data

### Requirement: Case matching in text filters
Report and block filters with `contains` or `starts_with` SHALL carry the query engine's `ignoreCase` setting to every query they filter, and a prompt SHALL apply its filter's setting to the viewer's answer. A saved filter without the setting SHALL keep matching case-sensitively. A true `ignoreCase` on another operator SHALL be reported as a problem with that filter. Descriptions of report filters and prompts SHALL say when the filter ignores case.

#### Scenario: Saved filter unchanged
- **WHEN** a report saved before this change with Brand contains "abc" is opened
- **THEN** it returns the same rows as before, and "ABC Toys" is not among them

#### Scenario: Block filter ignoring case
- **WHEN** a block filter Brand contains "abc" ignores case
- **THEN** that block shows "ABC Toys"

#### Scenario: Prompt answer ignoring case
- **WHEN** a prompt Brand contains ignores case and the viewer answers "abc"
- **THEN** the blocks show "ABC Toys"

#### Scenario: Description
- **WHEN** a report filter Brand contains "abc" ignores case
- **THEN** its description reads "Brand contains abc (any case)", and without the setting "Brand contains abc"

#### Scenario: Prompt description
- **WHEN** a report with that prompt answered "abc" is exported
- **THEN** the prompt's fact reads "Brand contains abc (any case)"

#### Scenario: Saved and reopened
- **WHEN** a report with a filter that ignores case is saved and opened again
- **THEN** the filter still ignores case

### Requirement: Case setting write protection
A client that does not declare support for case-insensitive filters SHALL not be able to save a report that has a filter ignoring case, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged. Reports without such filters SHALL save as before.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves over a report whose filter ignores case
- **THEN** the save is refused with `unsupported_write_features` and the filter still ignores case

### Requirement: Match case in the filter editor
The filter editor SHALL show a "Match case" checkbox for `contains` and `starts_with` only. A filter newly given one of those conditions SHALL start with the box clear, ignoring case. A saved filter without the setting SHALL show the box ticked, and saving it untouched SHALL not change it. Changing between the two conditions SHALL keep the choice; changing to another condition SHALL drop it, and changing back SHALL start with the box clear.

#### Scenario: New filter ignores case
- **WHEN** an editor adds a filter on Brand, chooses "contains" and types "abc"
- **THEN** "Match case" is clear and the saved filter matches "ABC Toys"

#### Scenario: Ticking Match case
- **WHEN** the editor ticks "Match case" on that filter and saves
- **THEN** the filter no longer matches "ABC Toys"

#### Scenario: Existing filter shown as case-sensitive
- **WHEN** an editor opens a filter saved before this change with "contains"
- **THEN** "Match case" is ticked, and saving without changes leaves the filter as it was

#### Scenario: Other conditions
- **WHEN** the condition is changed from "contains" to "is"
- **THEN** the checkbox is not shown and the saved filter has no case setting

#### Scenario: Between the text conditions
- **WHEN** the editor ticks "Match case" on a "contains" filter and changes the condition to "starts with"
- **THEN** "Match case" stays ticked

#### Scenario: Back to a text condition
- **WHEN** the condition of a saved case-sensitive "contains" filter is changed to "is" and back to "contains"
- **THEN** "Match case" is clear

### Requirement: Fields grouped by source folder
The Fields pane of the report editor and of a model's page SHALL nest each table's field folder under the data folder directories of the source file it comes from, with uploads under `uploads/`, leaving out directories shared by every table of the model. Directory folders SHALL collapse and be remembered like table folders.

#### Scenario: Tables from different directories
- **WHEN** a model's tables come from `silver/dnb/be.parquet` and `gold/company/lu.parquet`
- **THEN** the Fields pane shows `gold/` › `company/` with the `lu` table's fields, and `silver/` › `dnb/` with the `be` table's fields

#### Scenario: One directory
- **WHEN** all of a model's sources sit in `samples/`
- **THEN** the Fields pane shows the table folders at the top level, as before

#### Scenario: Collapsed directory remembered
- **WHEN** a user collapses `silver/` in the Fields pane and reopens the report
- **THEN** `silver/` is still collapsed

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

### Requirement: Copy and paste blocks
The report builder SHALL let an editor copy, cut and paste a block, with keys and with Copy, Cut and Paste in the block's context menu and the ribbon. A paste SHALL add a copy with a new id and the same settings to the active tab, select it, and be one undo step. Cut SHALL copy the block then remove it as one undo step. Report filters and prompts SHALL not travel with a block.

#### Scenario: Copy and paste on the same tab
- **WHEN** an editor selects a chart, presses Ctrl+C, then Ctrl+V
- **THEN** a second chart with the same fields and settings appears offset from the first, it is selected, and one Ctrl+Z removes it

#### Scenario: Paste onto another tab
- **WHEN** an editor copies a table, switches to another tab of the report and presses Ctrl+V
- **THEN** the table is added to that tab below its blocks, at the copied table's size

#### Scenario: Cut and paste
- **WHEN** an editor selects a text block, presses Ctrl+X, switches tab and presses Ctrl+V
- **THEN** the block is gone from the first tab and present on the second, and Ctrl+Z twice restores the original state

#### Scenario: Paste from the ribbon
- **WHEN** an editor copies a KPI tile with the context menu's Copy and then chooses Paste in the ribbon with no block selected
- **THEN** the KPI tile is pasted with its value, target and comparison fields

#### Scenario: Nothing to paste
- **WHEN** nothing has been copied in this browser
- **THEN** the Paste command is disabled with the hint "Nothing to paste" and Ctrl+V changes nothing

### Requirement: Block clipboard shared across the browser
A copied block SHALL stay available to every report builder open in the same browser, including other browser tabs, until something else is copied as a block. Paste commands SHALL enable as soon as a block is copied in any of them.

#### Scenario: Another browser tab
- **WHEN** an editor copies a chart in one browser tab and switches to a report open in a second browser tab
- **THEN** Paste is enabled there and pastes the chart

### Requirement: Paste into another report
A table, chart, crosstab or KPI block SHALL paste only into a report on the model it was copied from; otherwise the paste SHALL be refused with an explanation naming that model, changing nothing. Text and image blocks SHALL paste into any report. A block copied from a free-form report SHALL be resized to the target's layout when pasted into a grid report, and the reverse.

#### Scenario: Same model
- **WHEN** an editor copies a crosstab in report A and pastes it into report B on the same model
- **THEN** report B gets the crosstab with the same fields

#### Scenario: Different model
- **WHEN** an editor copies a table in a report on model Sales and pastes it into a report on model HR
- **THEN** nothing is added, and the builder says the block needs the Sales model

#### Scenario: Free-form to grid
- **WHEN** an editor copies a 480 by 320 pixel chart from a free-form report and pastes it into a grid report
- **THEN** the chart takes the grid size that the same block gets when its report switches to grid layout

### Requirement: Pasted images
An image block pasted into another report SHALL bring its image, uploaded to the target report. If the image can't be read or uploaded, the paste SHALL be refused with the reason, changing nothing.

#### Scenario: Image to another report
- **WHEN** an editor copies an image block and pastes it into another report
- **THEN** the pasted block shows the same image, and the target report saves without an unknown-image problem

#### Scenario: Image quota
- **WHEN** the target report already holds the most images it can
- **THEN** the paste is refused with the quota message

### Requirement: Pasted blocks bring their calculations
A pasted block SHALL bring the report calculations it uses, through its fields, filters and sort, with their dependencies, adding those the target lacks. If the target has a different calculation under the same id or the same label, or adding them would exceed the calculation limit, the paste SHALL be refused with an explanation, changing nothing.

#### Scenario: Calculation travels with the block
- **WHEN** an editor copies a table that shows the report calculation Margin and pastes it into another report on the same model without it
- **THEN** the target report gains Margin and the pasted table shows it

#### Scenario: Calculation in a block filter
- **WHEN** the copied chart filters on the report calculation Big order and is pasted into another report
- **THEN** the target report gains Big order and the chart keeps its filter

#### Scenario: Calculation clash
- **WHEN** the target report has a calculation called Margin with a different formula
- **THEN** the paste is refused and the builder says Margin differs in this report
