## MODIFIED Requirements

### Requirement: Report storage
A report SHALL belong to one model and SHALL hold:
- a name, unique ignoring case;
- an optional description;
- report filters, some of which may be prompts;
- a layout (free-form with snapping on or off, or grid);
- an ordered list of 0 to 20 blocks, each with a position and size.

The report SHALL record who created it and who last saved it, with times. A definition without layout, from before layouts existed, SHALL be read as a free-form layout that flows its blocks in order using their old widths.

#### Scenario: Duplicate name
- **WHEN** an editor creates a report named "sales" while "Sales" exists
- **THEN** the API answers 409 `name_taken`

#### Scenario: Report saved before layouts
- **WHEN** a report saved with a full-width table and two half-width charts is opened
- **THEN** the table spans the page and the two charts sit side by side below it, and the next save stores their positions

### Requirement: Report builder
Editors and admins SHALL build a report on a document canvas:
- The model's field tree sits on the left, the page canvas in the middle, and a properties panel on the right.
- Dropping a field on empty canvas space SHALL create a table holding that field at the drop point.
- Blocks SHALL be selected by clicking, then moved and resized on the canvas, removed, duplicated, retitled, and brought to the front or sent to the back.
- A table's columns SHALL be reorderable and removable from the table itself.
- Sort, top N, totals, chart type, block filters, and position and size SHALL be set in the properties panel.

#### Scenario: Build a table by dragging
- **WHEN** an editor drags Category from the field tree onto empty canvas space, then drags Net amount onto that table to the right of Category
- **THEN** a table appears where Category was dropped and shows net amount by category

#### Scenario: Move a block
- **WHEN** an editor drags a selected block's frame 100px to the right on a snapped free-form page
- **THEN** the block moves to the nearest 8px grid position, and the viewer shows it there after saving

### Requirement: Drop zones
In the builder, every block SHALL show a field bar listing its roles, whatever state its data is in: Columns for a table; Axis, Legend and Values for a chart; Rows, Columns and Values for a crosstab. Dropping a field on the field bar SHALL insert it at the marked position in that role. Dropping on Axis or Legend when it is filled SHALL replace the field. Dropping on a table's header SHALL insert a column at the marked position. Dropping on a chart's or crosstab's data area SHALL add a measure to the values. A dimension SHALL go to the chart's axis, or else its legend, or to the crosstab's rows.

A field that doesn't fit where it is dropped SHALL be refused with an explanation. Dropping a hierarchy SHALL add its top level. The properties panel SHALL list each role's fields, which can be reordered and removed, with a keyboard-accessible "Add field" menu. Fields SHALL also be droppable on the report filter bar and on a block's filters.

#### Scenario: Measure dropped on rows
- **WHEN** an editor drops a measure on a crosstab's Rows in its field bar
- **THEN** it is not added, and the builder says rows take dimensions

#### Scenario: Insert a column between two others
- **WHEN** an editor drops Year onto a table showing Category and Net amount, with the marker between them
- **THEN** the table's columns become Category, Year, Net amount

### Requirement: Reports screens
The Reports page SHALL list reports with name, model, last editor and last update time. It SHALL let editors and admins create a report by choosing a name and a model. Opening a report SHALL show the viewer, which lays out blocks as saved. Editors and admins SHALL see Edit, Duplicate and Delete. Delete SHALL ask for confirmation. A report with no blocks SHALL say so in the viewer.

#### Scenario: Create a report
- **WHEN** an editor chooses New report, names it "Sales overview" and picks the Retail model
- **THEN** the builder opens on an empty canvas that invites dragging a field onto it, and the report appears in the list after saving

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

## ADDED Requirements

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
Below 768px wide, the viewer SHALL stack blocks in reading order (top to bottom, then left to right). On wider screens, a free-form page wider than the window SHALL scroll sideways.

#### Scenario: Phone
- **WHEN** a viewer opens a free-form report with two side-by-side blocks on a 400px-wide screen
- **THEN** the left block shows above the right one, each the full width

### Requirement: Turn into
An editor SHALL be able to turn a block into a table, a crosstab, or a column, bar, line or pie chart, from its context menu or the properties panel. The block SHALL keep its title, position, size, and the filters and settings the new type allows. The change can be undone.

#### Scenario: Table to column chart
- **WHEN** an editor turns a table of Category, Year and Net amount into a column chart
- **THEN** the chart has Category as its axis, Year as its series and Net amount as its value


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
A report SHALL hold at most 20 blocks. Adding, duplicating or drop-creating a block beyond that SHALL be refused with an explanation and change nothing. Removing the last block SHALL leave an empty canvas.

#### Scenario: Twenty-first block
- **WHEN** an editor drags a field onto empty canvas space in a report with 20 blocks
- **THEN** no block is created, and the builder says a report holds at most 20 blocks

### Requirement: Undo history
The builder SHALL keep an undo history of the report's edits, including its name and description (at least 100 steps). It SHALL offer Undo and Redo buttons and Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z. One mouse move or resize SHALL be one step. Edits that change nothing or are refused SHALL add no step.

#### Scenario: Undo a move
- **WHEN** an editor drags a block to a new place and presses Ctrl+Z
- **THEN** the block is back where it was

### Requirement: Builder editing keys
With a block selected in the builder:
- Delete or Backspace SHALL remove it.
- Arrow keys SHALL move it by one grid step, or by 1px with snapping off; Shift moves 10 times as far.
- Escape SHALL clear the selection.

Keys typed into inputs SHALL not trigger these shortcuts.

#### Scenario: Undo a removal
- **WHEN** an editor selects a chart, presses Delete, then presses Ctrl+Z
- **THEN** the chart is back in the same place with the same fields
