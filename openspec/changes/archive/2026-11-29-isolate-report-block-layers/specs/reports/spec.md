# reports

## ADDED Requirements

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
