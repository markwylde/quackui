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
Users SHALL list, open and run only reports they can view. Creating, editing, renaming, duplicating, moving and deleting SHALL follow the effective report permissions of `access-control`. Viewers' writes, other than their own favourites, SHALL return 403 for any report id. For others, writing a visible report without edit SHALL return 403, and requests for a hidden report SHALL return 404. A report created without a folder SHALL go to the creator's My reports. Writes SHALL be CSRF-protected.

#### Scenario: Viewer opens a report
- **WHEN** a viewer opens a report they can view
- **THEN** they see its blocks with data and no Edit, Duplicate or Delete actions, and a save request returns 403

#### Scenario: Duplicate
- **WHEN** an editor with edit on its folder duplicates "Sales overview" into that folder
- **THEN** a new report "Sales overview (copy)" with the same model and definition exists at revision 1, owned by that editor

#### Scenario: Viewer stars a report
- **WHEN** a viewer marks a report they can view as a favourite
- **THEN** it succeeds, and marking a report they cannot view answers 404 with the same body as for an unknown id

### Requirement: Table blocks
A table block SHALL show its columns, dimensions and measures, in the chosen order, sorted by the chosen fields and cut to its top N (1–10,000) when set. New table blocks SHALL default to a top N of 250, which the editor MAY change or clear to show all rows up to the server's row cap. When the result was cut by its limit or the server's row cap, the block SHALL say so. Tables SHALL page their rows as their Rows per page option says (see Rows per page). Numbers SHALL be formatted for reading, and empty values SHALL show as blank. A column's header text, width, format and alignment, when set, SHALL be used in Editing and in Reading. Columns without a width SHALL size to fit. When the columns are wider than the block, the table SHALL scroll sideways.

#### Scenario: Top 5 products
- **WHEN** a table has Product name and Quantity, sorted by Quantity descending, top 5
- **THEN** it shows the 5 products with the highest quantity, highest first

#### Scenario: Column settings in Reading
- **WHEN** an editor renames the List price header to "Price", sets it to 140px wide with 2 decimals, saves, and opens Reading
- **THEN** the table's header reads "Price", the column is 140px wide, and 61.9 shows as 61.90

### Requirement: Chart blocks
A chart block SHALL use a supported template and SHALL be ready once its required roles and resources are configured. It SHALL use the field and value constraints of the selected template. Gauge uses a single numeric measure without a category.

#### Scenario: Invalid pie
- **WHEN** an editor adds a second measure to a pie chart
- **THEN** the builder refuses and explains that a pie shows one measure

#### Scenario: Sales by year and channel
- **WHEN** a column chart has Year as category, Channel as series and Net amount as measure
- **THEN** it draws one group of columns per year with one column per channel, and a legend naming the channels

### Requirement: Chart display limits
Category matrices and slices SHALL show at most 100 categories and 12 series plus one "Other" category and one "Other" series, which combine the rest so that the chart accounts for all of its data. Other templates SHALL use at most 2,000 input records and 2,000 generated items and preserve whole groups in input order. Charts SHALL provide an accessible text equivalent. Multiple series SHALL have a legend by default and remain identifiable in the data view when it is hidden.

#### Scenario: Too many categories
- **WHEN** a column chart without Max rows is drawn over 150 products
- **THEN** it draws the first 100 products and an "Other" column combining the other 50, and says that "Other" combines 50 categories

#### Scenario: Too many series
- **WHEN** a stacked column chart's split has 20 channels
- **THEN** it draws the first 12 channels and an "Other" series combining the other 8, and every stack adds up to its category's total

#### Scenario: Suppress a visible legend
- **WHEN** an editor hides the legend on a chart with multiple series
- **THEN** its accessible text equivalent still names each series

#### Scenario: Graph cap includes derived nodes
- **WHEN** drawing another edge and its new endpoints would exceed the generated item limit
- **THEN** the edge and endpoints are omitted as a group and the chart reports the omission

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
A block that is not yet ready (an empty table, a chart missing a required binding or resource, a crosstab without rows or measures) SHALL be saveable. It SHALL say what it still needs in the builder, SHALL show "Not set up yet" in the viewer, and SHALL never send a query.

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

A block whose ordinary query fails SHALL show the reason in place, without affecting other blocks:
- an invalid or incompatible field, naming the field;
- a model that needs review;
- a source that is not ready;
- a timeout;
- a busy server;
- a result that is too large;
- any other failure, with a generic message and a retry.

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
Blocks SHALL re-query shortly after an Editing change that affects the query. Rendering-only changes SHALL reuse the current result. Leaving Editing with unsaved changes SHALL go through the app's unsaved changes guard. Editing SHALL only be reachable by editors and admins. Viewers who open its URL SHALL see a not-authorised message.

#### Scenario: Unsaved changes
- **WHEN** an editor changes a block and chooses Reading without saving
- **THEN** the app asks Save, Don't save or Cancel

#### Scenario: Opening File keeps changes
- **WHEN** an editor changes a block, opens File › Reports and comes back
- **THEN** the change is still there and nothing asked to save

#### Scenario: Preview a new style
- **WHEN** an editor applies a palette or label style to a chart with a loaded result
- **THEN** the preview updates and the builder sends no new query for that edit

### Requirement: Drop zones
Fields SHALL be droppable on block-specific targets, the report filter bar, and block filters. An incompatible drop SHALL show a reason at the pointer. Dropping a hierarchy SHALL add its top level. For a selected block, Properties SHALL list the fields in each role and allow reorder and removal, with a keyboard-accessible "Add field" menu.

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
An editor SHALL be able to turn a block into a table, a crosstab, or any supported chart template from its context menu or the Properties pane. The block SHALL keep its title, position, size, and the filters and settings the new type allows. The change SHALL be undoable. KPI blocks SHALL NOT offer Turn into, and no block SHALL turn into a KPI.

#### Scenario: Table to column chart
- **WHEN** an editor turns a table of Category, Year and Net amount into a column chart
- **THEN** the chart has Category as its axis, Year as its series and Net amount as its value

#### Scenario: KPI has no Turn into
- **WHEN** an editor opens a KPI block's context menu
- **THEN** it offers no Turn into

### Requirement: Turn into keeps fields
Turning a block into another type SHALL keep every field the new type can hold. The builder SHALL match roles first, then fill compatible slots in display order. Original charts place dimensions in category then series and measures in values. Omitted field sorts are dropped. Max rows carries over where supported, capped at 100 for a category chart's Max categories, and Rows per page between tables and crosstabs. The builder SHALL identify fields, filters, limits and explicit options it leaves out.

#### Scenario: Chart to pie loses a measure
- **WHEN** an editor turns a column chart with Quantity and Net amount into a pie
- **THEN** the pie shows Quantity, and the builder says Net amount was left out

#### Scenario: Table to crosstab keeps its row options
- **WHEN** an editor turns a table with Max rows 20 and Rows per page 10 into a crosstab
- **THEN** the crosstab has Max rows 20 and Rows per page 10, and nothing is reported as left out

#### Scenario: Undo an incompatible chart option discard
- **WHEN** an editor turns a chart with an explicit Cartesian axis option into a gauge and undoes the conversion
- **THEN** the previous chart, fields and axis option are restored

#### Scenario: Table to column chart with a large limit
- **WHEN** an editor turns a table with Max rows 250 into a column chart
- **THEN** the chart has Max categories 100

#### Scenario: Table to scatter drops the limit
- **WHEN** an editor turns a table with Max rows 50 into a scatter chart
- **THEN** the scatter chart has no Max rows and the builder says the limit was left out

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

Reading SHALL show the report's prompts in a bar above the page (answer, Apply, Reset to default), the page as saved, and the report's model, revision and last save. Run now, Refresh Data, Schedules and, for editors and admins, Edit, Duplicate and Delete SHALL be on the Home tab. Refresh Data SHALL re-query without keeping a run.

#### Scenario: Same layout in both modes

- **WHEN** an editor saves a report with three blocks and switches to Reading
- **THEN** Reading shows the same three blocks in the same places

#### Scenario: Refresh keeps nothing

- **WHEN** a user chooses Refresh Data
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
- **WHEN** an editor drops the numeric dimension List price onto a column chart's named Values target
- **THEN** the chart adds "List price (Sum)" to Values and keeps its category and split bindings
- **AND** dropping the text dimension Brand on that target in a chart with room for another value adds "Brand (Count distinct)"

#### Scenario: Apply a style during a coordinated refresh
- **WHEN** an editor changes a chart colour while a report refresh for the same query inputs is in flight
- **THEN** the style edit starts no query and leaves that refresh active
- **AND** when the refresh succeeds the chart uses its new result and the chosen colour, and the report shows the completed refresh time

### Requirement: Part selection
In Editing, the selection SHALL be the report, a block, or a part of a block. Parts SHALL include table columns, chart roles and series, and crosstab row fields, column fields and values. The first click SHALL select the block. A click on a part of the selected block or its named equivalent SHALL select and highlight that part. A table column highlight SHALL cover the full column.

#### Scenario: Two clicks to a column
- **WHEN** an editor clicks the List price header of an unselected table, then clicks it again
- **THEN** the first click selects the table, and the second selects the List price column and highlights it top to bottom

#### Scenario: Select a chart's legend
- **WHEN** an editor clicks the legend or equivalent Legend target of a selected column chart that has Channel as its series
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
File › Reports SHALL show the folders the user can see, including My reports, and list the selected folder's viewable reports. Searching, the Favourites toggle and the Tag filter SHALL each cover all viewable reports whichever folder is selected, and SHALL show each result's folder. Searching SHALL match as Report content search describes and SHALL show where each result matched when that was not only the name. Move SHALL appear only when permitted.

#### Scenario: Search across folders
- **WHEN** a user searches for a report that is in a subfolder
- **THEN** it is listed with its folder, and reports they cannot view are not

#### Scenario: Match shown
- **WHEN** a user searches "churn" and a report's only match is a text block reading "Churn by month"
- **THEN** the report is listed with "Text: Churn by month" under its name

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
The Properties pane SHALL offer Max rows and Rows per page, in that order and with the same controls, for a selected table and for a selected crosstab. Clearing Max rows SHALL show all rows up to the server's row cap. A category chart SHALL offer Max categories only, from 1 to 100; other charts SHALL offer neither.

#### Scenario: The same options on both
- **WHEN** an editor selects a table and then a crosstab
- **THEN** each shows a Max rows field and a Rows per page choice of Off or a page size

#### Scenario: Changing the page size
- **WHEN** an editor sets a crosstab's Rows per page to 100 and saves
- **THEN** the crosstab pages at 100 rows in Editing and in Reading, and the change is one undo step

#### Scenario: Chart options
- **WHEN** an editor selects a column chart and then a scatter chart
- **THEN** the column chart shows Max categories and the scatter chart shows no row option

### Requirement: Report-wide data refresh

The Home ribbon in Editing and Reading SHALL offer **Refresh Data** for the open report. It SHALL reread the connected sources, bypass the result cache, and recalculate every ready block, including crosstab cells and enabled totals. Editing SHALL use the current draft. Reading SHALL use the saved report with its applied prompt answers and current drill state. Refresh SHALL leave saved revisions and run history intact.

#### Scenario: Refresh the unsaved draft

- **WHEN** an editor changes a block's fields and immediately selects **Refresh Data**
- **THEN** refresh uses the new fields without waiting for the ordinary preview debounce, updates the other ready blocks too, and leaves the report unsaved

#### Scenario: Refresh the current reading view

- **WHEN** a reader applies a prompt answer, drills into a block, and then refreshes
- **THEN** fresh queries reflect the applied answer and drill path, return every enabled crosstab total, and update only that report document

#### Scenario: Some blocks are waiting for input

- **WHEN** refresh runs on a report with ready blocks, incomplete blocks, or blocks waiting for required prompt answers
- **THEN** it recomputes the ready blocks and the other blocks keep their setup or prompt messages

#### Scenario: No block can run

- **WHEN** the report has no ready block
- **THEN** the ribbon explains why refresh is unavailable and the report does not get a refresh timestamp

### Requirement: Coordinated refresh results

During refresh the report SHALL keep its previous results visible and show **Refreshing data…**. It SHALL publish completed block outcomes together for the current query inputs. A block with a query error SHALL show the error in place. A batch-wide failure SHALL keep the previous results and show the reason. At most one refresh SHALL run for a given report view at a time.

#### Scenario: One query takes longer

- **WHEN** the table's new result is ready but the chart or a crosstab total is still computing
- **THEN** the report keeps its previous results until the whole refresh succeeds

#### Scenario: A block cannot be recalculated

- **WHEN** an invalid field or a per-query result size error prevents a block from finishing and other blocks succeed
- **THEN** the healthy blocks and the failed blocks' diagnostics appear together, and a crosstab whose cells or totals fail displays the error in place of the entire grid

#### Scenario: The batch fails

- **WHEN** the batch times out, a connected source changes, or another batch-wide failure occurs
- **THEN** the report applies none of the incoming results, explains the failure, and keeps the previous successful refresh time if it still applies

#### Scenario: The combined result is too large

- **WHEN** the batch exceeds its response budget
- **THEN** the report explains the limit, names the largest contributing blocks, and points to filters or row limits as ways to reduce the results

#### Scenario: Refresh during the initial load

- **WHEN** refresh starts before the ordinary previews have finished loading
- **THEN** the previews cannot publish while refresh is pending, and blocks without previous results resume ordinary loading if the batch fails

#### Scenario: The model version changed

- **WHEN** the server rejects refresh because it already has a newer model version
- **THEN** the report reloads the model definition, preserves unsaved edits, and uses the new definition to show any affected fields and prepare the next refresh

#### Scenario: Query inputs change during refresh

- **WHEN** a report edit, applied prompt answer, drill, or model change supersedes the inputs of a pending refresh
- **THEN** the old refresh cannot replace the current results or advance the current view's refresh time

### Requirement: Report refresh timestamp

Live blocks SHALL omit individual computation timestamps and cache labels. The footer SHALL show **Last refresh** for the displayed query inputs when a completed refresh produced at least one fresh block. It SHALL identify any failed block count. Pagination, row caps, column caps, and incomplete-data notices SHALL remain visible where applicable.

#### Scenario: Open a report using cached data

- **WHEN** a report first opens with cached block results from different times
- **THEN** the footer says **Not refreshed yet** and opening the report does not trigger a batch

#### Scenario: Display the completion time

- **WHEN** a refresh completes with fresh block data
- **THEN** one **Last refresh** value in the footer reflects the batch's completion time, and the live blocks show no computation timestamps or cache labels

#### Scenario: No block produced fresh results

- **WHEN** a completed batch produces only block errors
- **THEN** the errors appear in place and the footer explains that zero blocks refreshed without displaying a fresh timestamp

#### Scenario: Change the report after a successful refresh

- **WHEN** the report starts showing results for new query inputs
- **THEN** unchanged blocks keep their refreshed results, and the footer shows **Current view not refreshed** until the displayed inputs match a completed refresh

#### Scenario: Return to refreshed inputs

- **WHEN** a user drills away and then returns to the last refreshed inputs within the open document
- **THEN** the refreshed data and its timestamp return together, without restoring any older cached results

### Requirement: ECharts chart catalogue
The picker SHALL expose all 22 non-custom series in ECharts 6.1.0 with model bindings. It SHALL include the original types and presets for stacked bar and column, area, stacked area, doughnut, bubble, calendar heatmap, mixed bar/line and a registered range bar. Each preset SHALL list required and optional roles, cardinality, accepted values, plot limits, and applicable interactions.

#### Scenario: Create a specialised chart
- **WHEN** an editor selects Candlestick and binds the observation key, Date, Open, Close, Low, and High from prepared source rows
- **THEN** the chart draws the candles in date order and identifies the source fields in the data view

#### Scenario: Use a registered Custom series
- **WHEN** an editor selects Range bar and binds Category, Low, and High
- **THEN** the chart draws the interval between Low and High with its application-provided Custom renderer

#### Scenario: Combine chart series
- **WHEN** an editor selects the mixed bar/line preset and binds Revenue and Margin to separate series
- **THEN** both measures use the same category axis, and the editor can place Margin on a secondary value axis

### Requirement: Chart-specific field bindings
Bindings SHALL retain model field and aggregation identities through save, reload, duplication, and undo. Model-backed charts SHALL use report and block filters, prompts, and applicable drill, sort and Max rows controls. The editor SHALL refuse incompatible roles with a reason. Sorting SHALL be deterministic for equal ordered values.

#### Scenario: Gauge without a category
- **WHEN** an editor places a numeric revenue measure in a gauge's Value role and answers a Year prompt
- **THEN** the gauge renders the model's resulting revenue for that year with no category binding required

#### Scenario: Regional mapping
- **WHEN** an editor chooses an available map and binds a Region key and a numeric Sales measure
- **THEN** matching regions are coloured by Sales, and unmatched keys are reported without being assigned to other regions

### Requirement: Category chart bindings
Column, horizontal bar, line, area, stacked and pictorial bar presets SHALL take one category dimension and one or more numeric measures. An optional split limits the chart to one measure and disables Max categories. Mixed bar/line SHALL take a category and at least two numeric measures without a split. Pie, doughnut and funnel SHALL take a category and one numeric measure without a split and omit negative values with a note.

#### Scenario: Split stacked chart
- **WHEN** an editor binds Category, one numeric measure, and Channel as a split on a stacked column chart
- **THEN** the chart shows stacks by Channel, Properties shows Max categories as unavailable, and adding a second measure reports that a split chart shows one measure

#### Scenario: Negative doughnut slice
- **WHEN** a doughnut result contains a negative value
- **THEN** the chart omits that slice and reports why

#### Scenario: Negative values in Other
- **WHEN** a pie chart's "Other" slice combines categories whose total is negative
- **THEN** the chart omits the "Other" slice and reports why, like any other negative slice

### Requirement: Point and multidimensional chart bindings
Scatter and effect scatter SHALL accept numeric dimensions or measures for X and Y, optional independent identity and split dimensions, and optional numeric size. Bubble SHALL require size. Cartesian heatmap takes two coordinate dimensions and a numeric measure. Calendar heatmap takes date and a numeric measure. Radar and parallel take at least three and two numeric measures respectively, with optional entity. None of these charts SHALL offer Max rows.

#### Scenario: Coincident points
- **WHEN** a scatter chart uses raw X and Y dimensions with equal coordinates for multiple customers
- **THEN** the builder explains that those coordinates group together without an identity, and binding Customer as identity keeps those points separate while a Region split colours them independently

#### Scenario: Empty heatmap cell
- **WHEN** a heatmap receives a row with a null measure
- **THEN** the corresponding cell is empty and the data view identifies the missing value

### Requirement: Statistical chart source grain
Boxplot and candlestick SHALL use one prepared source row per category or time value, identified by a unique observation key. Boxplot binds numeric dimensions for min, Q1, median, Q3 and max. Candlestick binds numeric dimensions for open, close, low and high. Charts SHALL diagnose missing values, inconsistent ranges and multiple returned rows for the same category or time. Range bar SHALL take a category and two numeric measures and diagnose missing or reversed bounds.

#### Scenario: Detect duplicate candles
- **WHEN** two returned rows supply candles for the same date, even if they share an observation key
- **THEN** the chart identifies the ambiguous date and omits its candle

#### Scenario: Prepare boxplot data
- **WHEN** an editor tries to use raw transaction amounts for a boxplot
- **THEN** the role instructions explain that the five summary values must be available as numeric dimensions at the intended grouping grain

### Requirement: Hierarchy and relationship chart bindings
Tree, treemap, and sunburst SHALL take ordered dimension levels and an additive, non-negative numeric leaf weight. Incomplete paths and invalid weights SHALL be reported and omitted. Branch sums are layout weights. Graph, Sankey and chord SHALL bind source and target dimensions and a finite non-negative weight, optional for graph. Invalid edges SHALL be reported. A Sankey that cannot lay out a cycle SHALL offer its edge data.

#### Scenario: A relationship chart uses model values
- **WHEN** an editor binds Origin and Destination dimensions and a Shipment count measure to a Sankey chart
- **THEN** the chart draws the links from those dimension pairs with the measure as weight

#### Scenario: Refuse a non-additive hierarchy weight
- **WHEN** an editor tries to use Distinct customers as a treemap's leaf weight
- **THEN** the builder rejects the binding and explains that branch sizes require sums or counts additive across disjoint leaves

### Requirement: Time, geographic and scalar chart bindings
Theme river SHALL bind date and stream dimensions and one non-negative numeric measure. In a complete result, missing pairs contribute zero to geometry and appear as missing in the data view. Map SHALL take an asset, a region dimension and a numeric measure. Geographic lines SHALL take an asset and numeric longitude and latitude dimensions for each endpoint, with optional weight. Gauge SHALL take one numeric measure at report filter grain, with no Max rows.

#### Scenario: Compare time values without date shifts
- **WHEN** a calendar or time-oriented chart displays a model date in a browser west of UTC
- **THEN** the mark and displayed date stay on the model's original calendar day

### Requirement: Charts that require complete data
Boxplot, candlestick and theme river SHALL disable Max rows. When a chart budget prevents using the complete result, these charts SHALL replace the plot with available rows and a completeness notice. Theme river's generated item count includes its date-by-stream grid. Historical rendering SHALL apply the same decision to the recorded data. When the server's row cap cuts their result, they SHALL follow "Charts never draw a cut-off result".

#### Scenario: Truncation may hide observations
- **WHEN** a candlestick result is cut by the server's row cap
- **THEN** the chart is not drawn and says there is too much data to draw it

#### Scenario: Truncation may hide stream values
- **WHEN** a run's theme river result was cut by the server's row cap
- **THEN** the run says there is too much data to draw the chart instead of drawing it, and never treats a gap as zero

#### Scenario: Budget may hide stream values
- **WHEN** a theme river's date-by-stream grid exceeds its generated item budget
- **THEN** the chart shows the available rows and a completeness notice without treating gaps as zero

### Requirement: ECharts option coverage
The searchable tree and equivalent JSON editor SHALL cover the pinned upstream option inventory by path and variant. Each applicable option SHALL be directly editable, managed through a named control, or configurable through an approved reference. Exceptions SHALL be documented by path and confined to executable inputs, unsafe sinks, remote resources, excluded extensions or reproduced engine limitations. Unknown paths SHALL produce a diagnostic.

#### Scenario: Edit a deeply nested option
- **WHEN** an editor sets a continuous visual map's colours and a series' emphasis border width in JSON and applies the change
- **THEN** both settings appear in the option tree and survive reopening the saved report

#### Scenario: Configure chart interactions
- **WHEN** an editor adds inside zoom, a mark line, and a supported tooltip template to a compatible chart
- **THEN** Reading renders the reference line and formatted tooltip and lets the reader zoom the axis

#### Scenario: Inspect a managed path
- **WHEN** an editor searches for the source of the primary model data
- **THEN** the option tree identifies the model binding that supplies it and directs the editor to the binding controls

### Requirement: Advanced chart composition
Editors SHALL configure multiple compatible series, axes, coordinate systems and datasets through explicit references. Each effective timeline or responsive configuration SHALL default to at least one visible model-backed series, including typed adapter series and supported local transforms. Supplemental inline data SHALL be labelled in the data view. The editor SHALL reject replacement of model values through an option override.

#### Scenario: Inline comparison series
- **WHEN** an editor adds an inline target series alongside model-backed actuals
- **THEN** the data view identifies the target as inline, and a new prompt answer refreshes actuals while the target values stay fixed

#### Scenario: Protect a specialised model series
- **WHEN** an editor sets a media branch that replaces a model-backed Sankey's generated links with inline links
- **THEN** applying it fails at the protected path and the chart keeps its previous model-backed links

### Requirement: Stable option overrides
Series, component and model item overrides SHALL be keyed by stable identity. Inheritable component overrides SHALL reset to the inherited values when cleared. Non-component arrays SHALL replace the inherited array. Valid falsy values SHALL round-trip. A series or item that temporarily disappears after a filter change SHALL recover its saved overrides when it returns.

#### Scenario: Keep a filtered series style
- **WHEN** a Year prompt temporarily removes a series whose border was customised
- **THEN** its override remains stored, its colour slot is reserved in the open chart, and its colour and border return when the same series reappears

### Requirement: Chart option validation
Applying options SHALL be atomic in the builder, browser commands and report saves. The system SHALL report unknown, invalid, unavailable and conflicting options with their paths and reasons. Chart settings and model values SHALL be rendered as data. Only approved application references can select executable behavior or local assets. Validation applies to all option branches and embedded resources.

#### Scenario: Reject an invalid options draft
- **WHEN** an editor applies a draft with an invalid nested option
- **THEN** the editor reports its path and reason, and the current preview, saved settings, and history keep the last valid configuration

#### Scenario: Render model labels safely
- **WHEN** a model category contains markup, script-like text, or a remote resource reference
- **THEN** chart labels, tooltips, the data view, and toolbox views display it as data without executing script or fetching resources

#### Scenario: Reject a disallowed chart option
- **WHEN** a report save or browser edit submits a script callback or remote image source in a deeply nested option branch
- **THEN** it returns a validation error at the affected path and keeps the previous accepted definition

### Requirement: Chart configuration resource limits
Chart options and inline data SHALL be limited to 128 KiB per chart, with one separate inline map asset up to 128 KiB, 500 features and 8,000 vertices. A report SHALL allow at most 1 MiB of chart settings and assets. Limits SHALL apply to all branches and before save and render. Over-budget settings SHALL fail with a path and the exceeded limit.

#### Scenario: Oversize geometry
- **WHEN** an editor imports a single feature with more than 8,000 vertices
- **THEN** the import is rejected at the asset path with the vertex limit and the current chart remains usable

### Requirement: Chart rendering work limits
Settings that can multiply rendering work SHALL have a documented work limit or a reviewed renderer bound. Before rendering, the system SHALL check effective option and data combinations against the limits for generated ticks, calendar cells, annotations and graphics. It SHALL reject over-budget edits and show a path, limit and data fallback when a later result exceeds a computational limit.

#### Scenario: Small axis interval
- **WHEN** an editor sets a valid positive interval that would generate more than the chart's tick budget
- **THEN** the builder rejects it with the option path and limit, without attempting to draw those ticks

#### Scenario: Larger result crosses the budget
- **WHEN** a prompt changes the domain and a saved axis interval would now exceed the tick budget
- **THEN** the block shows a path and limit message and its data view, while the rest of the report remains usable

### Requirement: Chart appearance presets and controls
The editor SHALL provide three curated presets with light and dark variants for categorical, sequential and diverging colours. Applicable chart and series controls SHALL include colours, backgrounds, borders, opacity, line styles, text, axes, legends, labels, tooltips and gridlines. Settings SHALL support preview and reset to inheritance. Shipped text SHALL reach 4.5:1 contrast and essential visual boundaries SHALL reach 3:1.

#### Scenario: Choose a palette and change one series
- **WHEN** an editor changes the palette and then sets a series' fill and border
- **THEN** the series uses the explicit settings, the others inherit the palette, and resetting the series restores its palette styling

#### Scenario: Edit a chart part
- **WHEN** an editor selects a chart series
- **THEN** Properties offers appearance controls for the series alongside its applicable sort and aggregation controls

#### Scenario: Automatic palette in dark mode
- **WHEN** a reader switches to dark appearance with a chart using Automatic
- **THEN** the chart adapts its inherited colours, text and gridlines and retains explicit overrides

### Requirement: Default palette series identification
The shipped modern presets SHALL identify simultaneous series by a non-colour cue or direct label, including within the first 12 slots. Legend keys SHALL match their marks and gradient charts SHALL provide a labelled scale and accessible values. Explicit custom styling and Legacy SHALL retain the data view and preserve the author's effective styling.

#### Scenario: Identify a series in monochrome
- **WHEN** a reader views a chart with 12 simultaneous series in a shipped modern preset in grayscale
- **THEN** each series can be matched to its labelled legend entry by a unique non-colour cue or read directly from its label
- **AND** the data view identifies every series

### Requirement: Chart defaults and configuration persistence
For version-aware writers, fresh charts SHALL default to Automatic. Unversioned charts keep Legacy. Chart conversion, duplication and restoration through undo SHALL retain the effective preset, including Legacy. Saving SHALL retain bindings, authored options and configuration version. Each accepted options apply, reset, or preset change SHALL be one undoable edit.

#### Scenario: Create through a current client
- **WHEN** a version-aware client adds a fresh column chart alongside an older unversioned column chart
- **THEN** the new chart saves with Automatic and the existing chart retains Legacy

#### Scenario: Duplicate and restore a legacy chart
- **WHEN** an editor duplicates a legacy chart or deletes it, saves, undoes the deletion and saves again
- **THEN** the duplicate or restored chart keeps its legacy appearance and selected settings

#### Scenario: Convert a legacy chart
- **WHEN** an editor converts a legacy column chart to an area chart and then resets its preset
- **THEN** conversion preserves Legacy, and the reset selects Automatic

### Requirement: Chart configuration write compatibility
A write that submits or overwrites versioned chart settings SHALL require a supported chart write version. A missing or unsupported version SHALL cause a conflict before the report body or revision changes. Versionless writers SHALL still be able to save reports containing only unversioned chart shapes. The existing revision check SHALL also apply.

#### Scenario: Repeated saves from a versionless client
- **WHEN** a versionless client creates a report with traditional charts or adds one to a legacy-only report
- **THEN** the chart stays unversioned with Legacy and the client can update the report again

#### Scenario: Stale browser save
- **WHEN** an older browser that omits the chart write version sends a save that would discard chart options
- **THEN** the API returns a reload message and keeps the current options and revision

### Requirement: Historical chart compatibility
Historical runs SHALL use recorded results, labels, block IDs and configuration without querying to display. They SHALL preserve versioned chart defaults, explicit styles and asset revisions, with Automatic following the current surface. Old unversioned reports and runs SHALL retain their semantic bindings and style defaults. A chart-version failure SHALL leave its recorded data and other blocks accessible.

#### Scenario: Open an earlier run after changing a chart
- **WHEN** a run used a teal area chart and built-in map and later edits change the palette and map
- **THEN** the run continues to show the recorded chart settings, geometry and data, with no query sent

#### Scenario: Open a run with an unavailable chart version
- **WHEN** a saved run contains a chart whose configuration version is unavailable
- **THEN** the reader can open the run and see its other blocks and the unavailable chart's recorded data where present

#### Scenario: Open a legacy definition
- **WHEN** a saved report or run contains a horizontal bar chart with category, series, filters and sort and lacks ECharts settings
- **THEN** those fields and settings still determine the chart, and the document opens with legacy styling without requiring a save

### Requirement: Run again from chart history
Run again SHALL submit the previous prompt answers against the report revision currently saved and validate them before queuing a fresh run.

#### Scenario: Run again after changing a chart measure
- **WHEN** a run recorded Revenue with Year = 2024 and an editor later saves the chart with Quantity
- **THEN** opening the earlier run shows its recorded Revenue result without a data query
- **AND** choosing Run again starts a separate run of the saved revision that queries Quantity with Year = 2024

#### Scenario: The current report requires another answer
- **WHEN** the saved report adds a required prompt without a default and the previous answers cannot satisfy it
- **THEN** Run again reports the missing answer before queuing a run, and the reader can still view the original result

### Requirement: Chart renderer recovery and interactions
Charts SHALL resize with the report layout and respect reduced-motion preferences. Canvas and SVG SHALL provide keyboard-accessible chart data, eligible drill actions and enabled legend and zoom controls. Drill SHALL keep original field identities and typed values. Failed renders SHALL be isolated and provide a data view when results are available.

#### Scenario: Renderer failure in a report
- **WHEN** one chart fails to render in a report containing other blocks
- **THEN** the report remains usable, other blocks still display, and the failed chart offers its data in text form

#### Scenario: Drill from a chart with the keyboard
- **WHEN** a chart displays a drillable Year value for an identified model result and the reader activates it in the accessible data view
- **THEN** the chart drills with the same typed filter and row context as the corresponding unambiguous chart mark

#### Scenario: Native hierarchy navigation
- **WHEN** clicking a sunburst mark can navigate its visual hierarchy and also represents a model hierarchy value
- **THEN** the native gesture works and an explicit Drill action for the mark or data row performs the model drill

#### Scenario: Use legend and zoom by keyboard
- **WHEN** a reader tabs to the controls of a chart with legend selection and zoom enabled
- **THEN** the reader can toggle a named series and adjust zoom with either renderer

### Requirement: Chart field drop targets
A chart SHALL expose named role drop targets on the selected block or during a drag. A drop replaces a single binding or adds to a multi-binding role. Original charts retain axis, legend and plot assignments where those roles exist. Other charts identify a unique destination or offer a role choice. If an axis or legend cannot serve as a direct target, the block provides an equivalent named target.

#### Scenario: Axis with no native hit area
- **WHEN** an editor drags a compatible field onto an axis target of a chart whose native axis has no reliable hit area
- **THEN** its labelled block target accepts the field and shows the new binding in Properties

#### Scenario: Legacy chart plot drop
- **WHEN** an editor drops a measure on an original chart's plot
- **THEN** the builder adds it as a value where allowed
- **AND** a dimension dropped on the plot background fills an empty category first, then an available split role if compatible
- **AND** when neither role can accept the dimension the builder explains the refusal and keeps the bindings

### Requirement: Table field drop targets
The left and right thirds of a table column SHALL accept insertion at that edge and show a full-height insertion bar. The middle third SHALL accept replacement and display “Replace <column>”. An empty table SHALL accept a field as its first column.

#### Scenario: Drop on an empty table
- **WHEN** an editor drops a compatible field on an empty table
- **THEN** the builder inserts it as the first column

### Requirement: Crosstab field drop targets
Dropping a field on a crosstab's row-header band or column-header band SHALL insert it at the indicated position and show an insertion bar there. Dropping a measure on the data area SHALL add a value. Dropping a dimension on the data area SHALL add a row field.

#### Scenario: Drop on the crosstab data area
- **WHEN** an editor drops a dimension on the data area of a crosstab
- **THEN** the builder adds it as a row field

### Requirement: Max categories
A category chart's (column, bar, line, area, stacked, pictorial bar, mixed, pie, doughnut, funnel, range bar) Max rows SHALL limit the categories drawn, not its query's rows. The first N categories in the chart's sort order SHALL be drawn and every other category combined into one "Other" category aggregated from the underlying data. Without Max rows the limit SHALL be 100; above 100 it SHALL be treated as 100. Properties SHALL label it Max categories.

#### Scenario: Top 15 cities
- **WHEN** a bar chart of companies by city, sorted by count descending with Max rows 15, is drawn over several thousand cities
- **THEN** it draws the 15 largest cities and an "Other" bar whose count is the number of all other companies, the bars add up to the total, and no "Data incomplete" warning is shown

#### Scenario: Within the limit
- **WHEN** a pie chart with Max rows 12 has 8 legal forms
- **THEN** it draws 8 slices and no "Other" slice

#### Scenario: Saved limit above 100
- **WHEN** a column chart saved with Max rows 250 is drawn over 300 products
- **THEN** it draws 100 products and an "Other" column combining the other 200

#### Scenario: Sectioned chart
- **WHEN** a bar chart with Max categories 5 sits on a tab sectioned by region
- **THEN** each region's chart draws that region's top 5 categories and its own "Other" bar with its own count

#### Scenario: Range bar
- **WHEN** a range bar chart with Max categories 10 has 30 categories
- **THEN** it draws 10 ranges and an "Other" range whose low and high are aggregated over the other 20 categories

### Requirement: Max rows only on category charts
Only category charts SHALL offer Max rows. Scatter, effect scatter, bubble, heatmap, calendar heatmap, radar, parallel, tree, treemap, sunburst, graph, Sankey, chord, map and geographic lines SHALL NOT offer it, and a Max rows saved on them SHALL be ignored when their query runs.

#### Scenario: Saved scatter limit
- **WHEN** a report saved with a scatter chart whose Max rows is 500 is opened
- **THEN** the chart's query asks for all points, and Properties does not show Max rows

#### Scenario: Saving a chart with an ignored limit
- **WHEN** an editor saves a report whose heatmap still carries a Max rows from an earlier version
- **THEN** the save succeeds and the heatmap draws all of its data

### Requirement: Charts never draw a cut-off result
A chart SHALL NOT draw a result that the server's row cap cut. Instead of the plot it SHALL say there is too much data to draw the chart and ask for filters. The "Data incomplete" warning SHALL NOT appear on a chart. In a sectioned tab, this SHALL apply to each section whose rows the cap may have cut.

#### Scenario: Scatter over the row cap
- **WHEN** a scatter chart's query returns more points than the server's row cap
- **THEN** no points are drawn and the block says there is too much data to draw this chart, add filters to narrow it

#### Scenario: Run history
- **WHEN** a stored run's chart result was cut by the row cap
- **THEN** the run shows the same message instead of a partial chart

#### Scenario: Run from before folding
- **WHEN** a run stored before this change holds a top 15 bar chart whose result stopped at its own Max rows
- **THEN** the run still draws those 15 bars

### Requirement: Other marks
An "Other" category or series SHALL be labelled "Other" and drawn after the named ones. An "Other" series, and an "Other" category of a chart with one series, SHALL be drawn in a neutral colour. Either SHALL be named in tooltips, the text equivalent and the data view with the number of values it combines. Shared and embedded views SHALL draw "Other" the same way.

#### Scenario: Share link
- **WHEN** a folded chart is viewed through a share link
- **THEN** it draws the "Other" bar labelled "Other", not "(empty)"

#### Scenario: Other next to an empty category
- **WHEN** a chart has an "(empty)" category among its first categories and an "Other" category
- **THEN** both are drawn as separate marks with their own values

### Requirement: Other marks are not interactive
A mark whose category or series is "Other" SHALL NOT drill down, drill through, or filter other blocks, by click, keyboard or data view.

#### Scenario: Click Other
- **WHEN** a reader clicks the "Other" bar of a chart with drill-through
- **THEN** nothing opens and no filter is applied

#### Scenario: Named category in the Other series
- **WHEN** a reader clicks the "Other" segment of the Books stack in a stacked column chart split by channel
- **THEN** it does not filter or drill by Books

### Requirement: Report tags
A report SHALL hold 0 to 10 tags. A tag SHALL be trimmed, 1 to 32 characters, without control characters, and unique on the report ignoring case; repeats in other cases SHALL be dropped, keeping the first. Tags SHALL be shown to everyone who can view the report. Changing them SHALL need edit on the report and SHALL NOT change the revision, last saved time or last editor.

#### Scenario: Tag a report
- **WHEN** an editor with edit on "Sales overview" sets its tags to "Finance" and "Monthly"
- **THEN** its summary lists both tags, its revision and last saved time are unchanged, and a viewer of the report sees the tags too

#### Scenario: Case-insensitive duplicate
- **WHEN** an editor sets a report's tags to "Finance", "finance" and "Ops"
- **THEN** the report's tags are "Finance" and "Ops"

#### Scenario: Clear tags
- **WHEN** an editor sets a report's tags to none
- **THEN** the report has no tags

#### Scenario: Invalid tags
- **WHEN** an editor sets 11 distinct tags, a tag of 33 characters, an empty tag or a tag containing a line break
- **THEN** the API answers 400 `bad_request` and the tags are unchanged

#### Scenario: Who may tag
- **WHEN** a user with view but not edit on a report sets its tags
- **THEN** the API answers 403; a global viewer gets 403 for any report id, and an editor gets 404 for a report they cannot view

### Requirement: Concurrent tag changes
A tag change MAY name the tags it was made from. When the report's current tags differ, the API SHALL answer 409 `stale_tags` with the current tags and change nothing, and File › Reports SHALL show the current tags and say so.

#### Scenario: Someone else tagged first
- **WHEN** two editors see a report tagged "Finance", one adds "Ops", and the other then adds "Monthly"
- **THEN** the second change is refused with 409 `stale_tags`, the report stays tagged "Finance" and "Ops", and the second editor sees both

### Requirement: Tags travel with the report
Duplicate SHALL copy tags. Saving a report SHALL keep its tags, and a tag change SHALL NOT make an open editor's next save stale. Restoring an earlier revision SHALL keep the current tags, because tags are not part of revisions.

#### Scenario: Duplicate keeps tags
- **WHEN** an editor duplicates a report tagged "Finance"
- **THEN** the copy is tagged "Finance"

#### Scenario: Save after tagging
- **WHEN** an editor opens revision 3, another editor tags the report "Monthly", and the first editor saves
- **THEN** the save makes revision 4 and the report is still tagged "Monthly"

#### Scenario: Restore keeps tags
- **WHEN** a report tagged "Finance" is restored to a revision from before it was tagged
- **THEN** it is still tagged "Finance"

### Requirement: Editing tags
The report preview in File › Reports SHALL show the report's tags and, for users who can edit it, let them add and remove tags. Adding a tag SHALL suggest tags already used on reports the user can view. Users who cannot edit SHALL see the tags without controls.

#### Scenario: Add a tag from the preview
- **WHEN** an editor selects a report, adds the tag "Monthly" in its preview and confirms
- **THEN** the tag appears on the report's row and preview without reopening the page

#### Scenario: Remove a tag
- **WHEN** an editor removes "Monthly" from a report's preview
- **THEN** the row and preview no longer show it

#### Scenario: Read-only tags
- **WHEN** a viewer selects a tagged report
- **THEN** the preview shows its tags with no add or remove controls

### Requirement: Favourite reports
Any signed-in user SHALL be able to mark and unmark a report they can view as a favourite; both SHALL be idempotent. Favourites SHALL be personal: a report's summary SHALL say whether it is the caller's favourite and SHALL NOT reveal anyone else's. Marking or unmarking a report the user cannot view SHALL answer 404. A favourite on a report the user can no longer view SHALL not be listed, and SHALL be listed again if they regain access. Deleting a report or user SHALL remove its favourites.

#### Scenario: Star a report
- **WHEN** a viewer marks "Sales overview" as a favourite
- **THEN** its summary says it is their favourite, and another user's summary of it says it is not

#### Scenario: Unstar twice
- **WHEN** a user unmarks a favourite and then unmarks it again
- **THEN** both succeed and the report is not their favourite

#### Scenario: Access lost
- **WHEN** a user's favourite report moves to a folder they cannot view
- **THEN** it is no longer in their favourites, and it returns when they are given view on that folder

#### Scenario: Report deleted
- **WHEN** a starred report is deleted
- **THEN** no favourite of it remains

### Requirement: Favourites and tags in File › Reports
File › Reports SHALL show on each row a star that marks or unmarks the report without opening it, and the report's tags. The preview SHALL show the same star. The page SHALL offer a Favourites toggle and a Tag filter listing, once each ignoring case, the tags on reports the user can view. Tag filtering SHALL ignore case. These filters SHALL combine with each other, the model filter and search.

#### Scenario: Only favourites
- **WHEN** a user turns on Favourites with a folder selected
- **THEN** the list shows only the reports they starred, from every folder

#### Scenario: Filter by tag
- **WHEN** reports are tagged "Finance" and "finance", and a user picks Finance and the model Retail
- **THEN** the Tag filter offers Finance once and the list shows only Retail reports with either tag

#### Scenario: Hidden tags not offered
- **WHEN** a tag is only on reports a user cannot view
- **THEN** the Tag filter doesn't offer it

#### Scenario: Star from the row
- **WHEN** a user clicks the star on a row
- **THEN** the report becomes a favourite and is not opened

### Requirement: Report content search
Searching reports SHALL require each word of the query, ignoring case, to appear in at least one place: the report's name, description, tags, tab names, block titles, text block text as displayed, alt text of non-decorative images, column header text, prompt labels or report calculation labels. It SHALL cover only reports the user can view and SHALL NOT match model field ids or labels, chart options, or data. An empty or blank query SHALL not search.

#### Scenario: Search by block title
- **WHEN** a user searches "margin trend" and a report has a chart titled "Margin trend by month"
- **THEN** that report is listed and its match is "Title: Margin trend by month"

#### Scenario: Words across places
- **WHEN** a user searches "finance churn" and a report is tagged "Finance" and has a text block mentioning churn
- **THEN** that report is listed

#### Scenario: Markdown is searched as displayed
- **WHEN** a text block reads `**Churn** see [notes](https://example.com/x)` and a user searches "https"
- **THEN** that report is not listed for that text, and searching "churn notes" lists it

#### Scenario: Field ids don't match
- **WHEN** a table uses the field `orders.net_amount` with no header text and a user searches "net_amount"
- **THEN** that report is not listed for its field

#### Scenario: Hidden report not found
- **WHEN** a user searches for text that only appears in a report they cannot view
- **THEN** no report is listed

### Requirement: Search API
`GET /api/reports` SHALL take an optional `q` of at most 200 characters, answering 400 `bad_request` when longer; with `folderId` it SHALL search that folder only. With a non-blank `q`, each listed report SHALL carry a match naming where it matched, as Search match describes.

#### Scenario: Query too long
- **WHEN** a user calls `GET /api/reports` with a `q` of 201 characters
- **THEN** the API answers 400 `bad_request`

### Requirement: Search match
A match SHALL name one place, `name`, `description`, `tag`, `tab`, `title`, `text`, `image`, `column`, `prompt` or `calculation`, with its text shortened around the matched word. When the name holds every word the match SHALL be the name; otherwise it SHALL be the first other place, in that order, holding a word the name lacks.

#### Scenario: Name match
- **WHEN** a user calls `GET /api/reports?q=sales` and "Sales overview" is listed
- **THEN** its match is `name` with "Sales overview"

#### Scenario: Name and content
- **WHEN** a user searches "sales churn" and "Sales overview" has a text block mentioning churn
- **THEN** its match is `text` with the churn text
