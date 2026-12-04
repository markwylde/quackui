## ADDED Requirements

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

## MODIFIED Requirements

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
