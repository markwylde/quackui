# browser-commands Specification

## Purpose

TBD - created by archiving change add-relative-date-filters. Update Purpose after archive.

## Requirements

### Requirement: Period commands
Filter, prompt, run and schedule commands SHALL accept periods, and report commands SHALL read and set the report time zone. Command help SHALL describe the period forms, and inspection SHALL include resolved dates.

#### Scenario: Add a period filter
- **WHEN** an agent adds a "last 7 days" filter and inspects the block result
- **THEN** it sees the resolved start and end dates and zone

### Requirement: Calculation commands
Browser commands SHALL list, validate, create, edit and delete model and report calculations with the interface's permissions, draft, undo and error behaviour. Command help SHALL describe the formula language and give examples of each role.

#### Scenario: Validate before creating
- **WHEN** an agent validates a formula with an unknown reference
- **THEN** it receives the problem and position, and the draft is unchanged

### Requirement: Conditional formatting commands
Browser commands SHALL read, set, reorder and clear highlight rules and colour scales with the editor's validation, permissions and undo. Rendered table inspection SHALL report each shown cell's matched rule and tone.

#### Scenario: Verify a highlight
- **WHEN** an agent adds a rule and inspects the rendered table
- **THEN** it can tell which cells matched the rule

### Requirement: Report content commands
Browser commands SHALL manage and switch tabs, move blocks between tabs, set sections, create and edit text and image blocks, upload images and inspect sectioned results, with the interface's permissions, validation, undo and limits. Block commands given no tab SHALL act on the active tab.

#### Scenario: Build a cover tab
- **WHEN** an agent adds a tab, uploads an image and adds text and image blocks
- **THEN** it receives their ids and the canvas shows them as unsaved draft changes
