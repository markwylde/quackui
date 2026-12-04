# Spec Delta

## ADDED Requirements

### Requirement: Value format commands
Browser commands SHALL read and set table column formats, crosstab and chart field formats and model dimension and measure default formats, with every format kind, the editor's validation, permissions and undo. Command help SHALL describe the format kinds and the custom pattern language.

#### Scenario: Set a crosstab measure format
- **WHEN** an agent sets a crosstab measure to Currency EUR and inspects the block
- **THEN** the block's field formats include it and the rendered cells read like `€1,235`

#### Scenario: Invalid pattern
- **WHEN** an agent sets a Custom pattern `0 units`
- **THEN** it receives the problem and the draft is unchanged
