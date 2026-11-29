## ADDED Requirements

### Requirement: Chart layout while editing
On the editable canvas, showing or hiding a chart's role buttons SHALL NOT change the size, position or scroll offset of its plot or data table. This covers selecting and deselecting the chart, and starting, moving and cancelling a field drag.

#### Scenario: Select and deselect a chart
- **WHEN** an editor selects a column or doughnut chart that has data, then deselects it
- **THEN** its role buttons appear over the top of the chart and go again, and the plot keeps its size and position throughout

#### Scenario: Drag a field
- **WHEN** an editor drags a field over a chart and cancels the drag
- **THEN** the chart shows its role buttons during the drag, and its plot and bindings are unchanged

### Requirement: Chart role buttons
The role buttons SHALL be drawn in one row over the top of the chart within its block, SHALL stay in place when the block's content scrolls, SHALL be readable over the plot, and SHALL not be drawn over a block in front. Except on the buttons and the role chooser's message, the chart SHALL still take clicks and drops under the existing drop rules. A chart's message in place of its plot SHALL not be covered. Reading SHALL show no role buttons.

#### Scenario: Drop on a role button
- **WHEN** an editor drops a field on a role button that accepts it
- **THEN** the field is bound to that role, and the marker was drawn on that button while dragging

#### Scenario: Incompatible role button
- **WHEN** an editor drags a field over a role button that doesn't accept it
- **THEN** the drop is refused with the reason at the pointer

#### Scenario: Scrolled chart data
- **WHEN** a selected chart shows its data table and the editor scrolls the block
- **THEN** the role buttons stay at the top of the chart

#### Scenario: Narrow chart with many roles
- **WHEN** an editor selects a chart too narrow for its role labels
- **THEN** the buttons stay in one row within the block, with shortened labels, and the plot keeps its size

#### Scenario: Plot below the buttons
- **WHEN** an editor drops a measure on the plot of a selected column chart, below its role buttons
- **THEN** the measure is added as a value

#### Scenario: Chart still needing fields
- **WHEN** an editor inserts a chart, which is selected and has no fields
- **THEN** the message saying which fields it needs is below the role buttons, and stays there when the chart is deselected
