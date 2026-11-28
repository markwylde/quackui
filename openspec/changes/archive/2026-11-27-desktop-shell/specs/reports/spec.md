# Spec Delta

## MODIFIED Requirements

### Requirement: Report builder
Editors and admins SHALL build a report in the report document's Editing mode:
- The model's field tree sits in the left pane (Fields), the page in the document, and the properties of the selection in the right pane (Properties).
- Dropping a field on empty canvas space SHALL create a table holding that field at the drop point.
- Blocks SHALL be selected by clicking, then moved and resized on the canvas, removed, duplicated, retitled, and brought to the front or sent to the back.
- A table's columns SHALL be reorderable and removable from the table itself.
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

### Requirement: Builder feedback
Blocks SHALL re-query shortly after each change in Editing. Leaving Editing with unsaved changes SHALL go through the app's unsaved changes guard. Editing SHALL only be reachable by editors and admins. Viewers who open its URL SHALL see a not-authorised message.

#### Scenario: Unsaved changes
- **WHEN** an editor changes a block and chooses Reading without saving
- **THEN** the app asks Save, Don't save or Cancel

#### Scenario: Opening File keeps changes
- **WHEN** an editor changes a block, opens File › Reports and comes back
- **THEN** the change is still there and nothing asked to save

### Requirement: Reports screens
File › Reports SHALL list reports with name, model, last editor and last update time, filterable by model, with a preview of the selected report. File › New SHALL let editors and admins create a report by choosing a name and a model. Opening a report SHALL open its document in Reading, which lays out blocks as saved. Editors and admins SHALL see Edit (Editing), Duplicate and Delete. Delete SHALL ask for confirmation. A report with no blocks SHALL say so in Reading.

#### Scenario: Create a report
- **WHEN** an editor chooses File › New, names a report "Sales overview" and picks the Retail model
- **THEN** its document opens in Editing on an empty canvas that invites dragging a field onto it, and the report appears in File › Reports after saving

## ADDED Requirements

### Requirement: Report document in Reading
Reading SHALL show the report's prompts in a bar above the page (answer, Apply, Reset to default), the page as saved, and the report's model, revision and last save. Run now, Refresh data, Schedules and, for editors and admins, Edit, Duplicate and Delete SHALL be on the Home tab. Refresh data SHALL re-query without keeping a run.

#### Scenario: Same layout in both modes
- **WHEN** an editor saves a report with three blocks and switches to Reading
- **THEN** Reading shows the same three blocks in the same places

#### Scenario: Refresh keeps nothing
- **WHEN** a user chooses Refresh data
- **THEN** the blocks re-query and no new run is listed in History
