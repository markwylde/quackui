# Spec Delta

## MODIFIED Requirements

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

### Requirement: Block count limits
A tab SHALL hold at most 20 blocks and a report at most 60, counting text and image blocks. Adding, duplicating, moving or drop-creating a block beyond either limit SHALL be refused with an explanation and change nothing. Removing a tab's last block SHALL leave an empty canvas.

#### Scenario: Twenty-first block
- **WHEN** an editor drags a field onto empty canvas space on a tab with 20 blocks
- **THEN** no block is created, and the builder says a tab holds at most 20 blocks

#### Scenario: Sixty-first block
- **WHEN** a report has 60 blocks and an editor adds one on a tab with fewer than 20
- **THEN** it is refused, and the builder says a report holds at most 60 blocks
