## ADDED Requirements

### Requirement: Drill-through commands
Browser commands SHALL read, set and clear a block's drill-through setting with the editor's validation, permissions and undo. Command help SHALL describe Show rows and Open report.

#### Scenario: Set show rows
- **WHEN** an agent sets Show rows with three columns on a table and reads the block back
- **THEN** it sees the setting with those columns and the default row limit, and undo removes it

#### Scenario: Set open report
- **WHEN** an agent sets Open report on a chart naming another report and reads the block back
- **THEN** it sees the target report id

#### Scenario: Invalid column
- **WHEN** an agent sets Show rows with an unknown field
- **THEN** it receives a problem naming the field, and the draft is unchanged
