# Spec Delta

## ADDED Requirements

### Requirement: Report calculations
Editors and admins SHALL be able to create, edit and delete a report's own calculations, which MAY reference model fields, model calculations and other calculations in that report. They SHALL be saved with the report, copied on duplicate, kept in run snapshots and visible only within that report. Labels SHALL be unique in the report and differ from model field labels, ignoring case. Reports saved without calculations SHALL stay valid.

#### Scenario: Margin percentage
- **WHEN** an editor creates "Margin %" as `[Margin] / [Net amount]` and drops it on a table by Category
- **THEN** the table shows each category's margin percentage, and Reading shows the same after saving

### Requirement: Calculations behave as fields
A calculation SHALL be usable wherever a field of its role and type is, including blocks, filters, prompts and their value lists, sorts, column settings, chart bindings, runs and alerts. A numeric dimension calculation SHALL offer numeric dimension aggregations. A measure calculation SHALL offer no aggregation choice and SHALL be non-additive.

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
