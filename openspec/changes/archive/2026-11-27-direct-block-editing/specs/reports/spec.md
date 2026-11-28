# Spec Delta

## MODIFIED Requirements

### Requirement: Report storage
A report SHALL belong to one model and SHALL hold:
- a name, unique ignoring case;
- an optional description;
- report filters, some of which may be prompts;
- a layout (free-form with snapping on or off, or grid);
- an ordered list of 0 to 20 blocks, each with a position and size.

A table block SHALL store each column as a field with optional header text, width, format and alignment. The report SHALL record who created it and who last saved it, with times. A definition without layout, from before layouts existed, SHALL be read as a free-form layout that flows its blocks in order using their old widths. A table whose columns were saved as plain field ids SHALL be read as columns with no settings.

#### Scenario: Duplicate name
- **WHEN** an editor creates a report named "sales" while "Sales" exists
- **THEN** the API answers 409 `name_taken`

#### Scenario: Report saved before layouts
- **WHEN** a report saved with a full-width table and two half-width charts is opened
- **THEN** the table spans the page and the two charts sit side by side below it, and the next save stores their positions

#### Scenario: Table saved before column settings
- **WHEN** a report whose table stored its columns as the field ids of Brand and List price is opened
- **THEN** the table shows Brand and List price with default headers, widths, formats and alignment, and the next save stores them as columns

### Requirement: Table blocks
A table block SHALL show its columns, dimensions and measures, in the chosen order, sorted by the chosen fields and cut to its top N (1–10,000) when set. When the result was cut by the server's row cap, the block SHALL say so. Numbers SHALL be formatted for reading, and empty values SHALL show as blank. A column's header text, width, format and alignment, when set, SHALL be used in Editing and in Reading. Columns without a width SHALL size to fit. When the columns are wider than the block, the table SHALL scroll sideways.

#### Scenario: Top 5 products
- **WHEN** a table has Product name and Quantity, sorted by Quantity descending, top 5
- **THEN** it shows the 5 products with the highest quantity, highest first

#### Scenario: Column settings in Reading
- **WHEN** an editor renames the List price header to "Price", sets it to 140px wide with 2 decimals, saves, and opens Reading
- **THEN** the table's header reads "Price", the column is 140px wide, and 61.9 shows as 61.90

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

### Requirement: Builder editing keys
With a block selected in the builder and no part selected:
- Delete or Backspace SHALL remove it.
- Arrow keys SHALL move it by one grid step, or by 1px with snapping off; Shift moves 10 times as far.
- Escape SHALL clear the selection.

With a part selected:
- Delete or Backspace SHALL remove that field from the block.
- Left and Right SHALL select the previous or next part of the same kind.
- Alt+Left and Alt+Right SHALL move a table column or crosstab field one place.
- Escape SHALL select the block.

Keys typed into inputs SHALL not trigger these shortcuts.

#### Scenario: Undo a removal
- **WHEN** an editor selects a chart, presses Delete, then presses Ctrl+Z
- **THEN** the chart is back in the same place with the same fields

#### Scenario: Remove a selected column
- **WHEN** an editor selects the List price column of a table and presses Delete
- **THEN** the column is removed, the table stays selected, and Ctrl+Z restores the column with its settings

#### Scenario: Escape climbs the selection
- **WHEN** an editor has a table column selected and presses Escape twice
- **THEN** the first press selects the table, and the second clears the selection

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

## ADDED Requirements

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
- A chart or crosstab part SHALL offer its sort and aggregation where allowed.

#### Scenario: Column properties
- **WHEN** an editor selects a table's List price column
- **THEN** Properties shows Report › <table title> › List price, with header text, width, sort, aggregation, format and alignment for that column

#### Scenario: Breadcrumb up to the block
- **WHEN** a column is selected and the editor clicks the table's name in the breadcrumb
- **THEN** the table is selected and Properties shows its block settings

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
- Automatic.
- Number, with 0 to 6 decimals and an optional thousands separator.
- Percent, with 0 to 6 decimals, showing 0.125 as 12.5%.
- For date columns: Date, Month or Year.

Alignment SHALL be Automatic (numbers right, everything else left), Left, Centre or Right. Header text SHALL be at most 200 characters, and empty header text SHALL mean the field's label.

#### Scenario: Percent format
- **WHEN** an editor sets the Discount pct column to Percent with 1 decimal
- **THEN** a value of 0.125 shows as 12.5%

#### Scenario: Header text cleared
- **WHEN** an editor clears a renamed column's header text
- **THEN** the header shows the field's label, including any aggregation suffix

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
