## ADDED Requirements

### Requirement: Cross-filter settings
A table, chart or crosstab block SHALL have a setting "Clicks filter other blocks", off by default. Every data block SHALL have a setting "Filtered by other blocks", on by default. Both SHALL be set in the block's Properties and saved with the report.

#### Scenario: Turning it on
- **WHEN** an editor ticks "Clicks filter other blocks" on a chart and saves
- **THEN** the report reopens with the setting still on, and blocks without it behave as before

### Requirement: Select values to filter other blocks
In Reading, clicking a non-empty, unmasked dimension value in a block with "Clicks filter other blocks" on SHALL select it instead of drilling: a table cell or crosstab header selects its value, and a chart mark its category and series values. Every other data block on the same tab with "Filtered by other blocks" on SHALL re-query filtered to the selected values, on top of its other filters. Selections from several blocks SHALL all apply. A block SHALL never be filtered by its own selection.

#### Scenario: Chart filters a table
- **WHEN** a viewer clicks the Toys bar in a Sales by category chart that filters other blocks
- **THEN** the tab's table shows only Toys rows, the chart still shows every category, and the Filtered by bar shows Category: Toys

#### Scenario: Block that opts out
- **WHEN** a table on the tab has "Filtered by other blocks" off and a viewer selects Toys in the chart
- **THEN** that table does not re-query and still shows every category

#### Scenario: Series mark
- **WHEN** a viewer clicks the 2024 segment of the Toys bar in a chart with Year as its series
- **THEN** the other blocks filter on Category = Toys and Year = 2024

### Requirement: One selection per block
A block SHALL hold at most one selection: clicking another value SHALL replace it and clicking the selected value SHALL clear it. A selected table cell or crosstab header SHALL be shown as selected.

#### Scenario: Clicking again clears
- **WHEN** the viewer clicks the selected Toys bar again
- **THEN** the selection is cleared and the table shows every category

### Requirement: Selections are temporary
Selections SHALL be per viewer, SHALL never be saved or put in the URL, and SHALL not apply to runs or schedules. Refresh and exports of the view SHALL include them.

#### Scenario: Run now
- **WHEN** a viewer with Toys selected starts a run of the report
- **THEN** the run's blocks are not filtered to Toys

### Requirement: Active selections bar
While any selection applies on the tab, the viewer SHALL show a "Filtered by" bar above its blocks listing each selection as the field labels and values, with a button to remove each one and a "Clear all" button.

#### Scenario: Clear all
- **WHEN** a viewer has selections in two blocks and chooses Clear all
- **THEN** both selections are cleared, the bar disappears and every block shows unfiltered data

### Requirement: Cross-filter write protection
A client that does not declare support for cross-filtering SHALL not be able to save a report that uses either cross-filter setting, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves over a report whose chart filters other blocks
- **THEN** the save is refused with `unsupported_write_features` and the setting remains
