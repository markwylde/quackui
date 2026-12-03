# conditional-formatting Specification

## Purpose

Let report authors draw readers' attention to values in tables and crosstabs, readably in every theme.

## Requirements

### Requirement: Highlight rules
Editors SHALL be able to give each table column and each crosstab measure up to 10 ordered highlight rules. A rule SHALL have a condition on the cell's own value and a style. The first matching rule SHALL win. Reports without rules SHALL stay valid and look as before.

#### Scenario: Order decides
- **WHEN** the rules are "below 0: negative" then "below 100: warning" and a value is -5
- **THEN** the cell uses the negative style only

### Requirement: Rule conditions
Conditions SHALL suit the value's type: numbers and dates take equals, not equals, less than, at most, greater than, at least, between (inclusive), is empty and is not empty; text takes equals, not equals, contains, starts with and the empty tests; booleans take equals and the empty tests. Text matching SHALL ignore case. Only "is empty" SHALL match empty values. Numbers SHALL be compared exactly and unrounded, including values and thresholds beyond ordinary floating-point precision.

#### Scenario: Display rounding
- **WHEN** a value 0.996 is shown as 1.00 and the rule is "at least 1"
- **THEN** the rule does not match

#### Scenario: Large integers
- **WHEN** a cell holds 9007199254740993 and the rule is "equals 9007199254740992"
- **THEN** the rule does not match

#### Scenario: Minimum of text
- **WHEN** an editor saves a "contains" rule on a column showing the minimum of Brand
- **THEN** the save is accepted

#### Scenario: Invalid condition
- **WHEN** a save puts "greater than" on a text column
- **THEN** it is rejected with `invalid_report`, naming the block and column

### Requirement: Rule styles
A style SHALL have a tone (positive, negative, warning, information, neutral or accent), applied as a fill or as text colour, with optional bold, icon (up, down, check, cross, warning or dot) and note of up to 80 characters. Custom colour values SHALL not be accepted.

#### Scenario: Flag losses
- **WHEN** Margin has the rule "less than 0: negative fill, down icon, note Loss"
- **THEN** negative margins show the fill and icon, with "Loss" available on the cell

### Requirement: Accessible and theme-aware highlighting
Every tone and scale colour SHALL keep cell text at a contrast of at least 4.5:1 in light and dark themes. Every highlight rule SHALL give a cue besides colour: an icon or bold. Assistive technology SHALL be told the matched rule's note, or else its condition. Highlighting SHALL remain visible in forced-colours mode through the non-colour cue.

#### Scenario: Colour only is refused
- **WHEN** an editor tries to remove both the icon and bold from a rule
- **THEN** the editor keeps one of them and says why

#### Scenario: Theme switch
- **WHEN** a viewer changes from the light to the dark theme
- **THEN** highlights switch to the dark colours and stay readable

### Requirement: Colour scales
A numeric table column or crosstab measure SHALL be able to have one colour scale, sequential or diverging, using blue, green or amber (sequential) or red-green, red-blue or orange-blue (diverging). Ends SHALL default to the lowest and highest returned value and MAY be fixed; a diverging scale SHALL have a midpoint, 0 by default. Out-of-range values SHALL take the end colour. Empty values SHALL be unfilled. A matching highlight rule SHALL override the scale in that cell.

#### Scenario: All values equal
- **WHEN** every value in a scaled column is the same and the ends are automatic
- **THEN** all non-empty cells take one colour without error

### Requirement: Scale and rule scope
Automatic scale ends SHALL come from all rows the block returned, not only the current page; crosstab rows and columns left out by the block's limits SHALL not count. In crosstabs, each measure SHALL be scaled and matched separately. Totals SHALL be excluded from rules unless the author includes them, and SHALL never be part of a colour scale.

#### Scenario: Paging
- **WHEN** a viewer turns to page two of a scaled table
- **THEN** equal values have the same colour as on page one

### Requirement: Editing formatting
Editors SHALL add, edit, reorder and remove rules and scales in Properties for the selected column or crosstab measure, by pointer or keyboard, with a preview. Each change SHALL be one undo step and SHALL not re-query the block. Reading and run history SHALL apply the saved or recorded formatting. Viewers SHALL not change it.

#### Scenario: Past run
- **WHEN** rules are changed after a run
- **THEN** that run still shows the formatting it ran with

### Requirement: Formatting follows its field
Rules and scales SHALL stay with their column or measure through reorder, resize, relabel, aggregation change and block duplicate. Formatting invalid for a changed value type SHALL be removed with a notice. Turning between table and crosstab SHALL keep measure formatting. Replacing or removing a field, or turning into a chart, SHALL drop its formatting, and Turn into SHALL say what was left out.

#### Scenario: Table to crosstab
- **WHEN** a table with a highlighted measure and a highlighted dimension is turned into a crosstab
- **THEN** the measure keeps its rules, and the builder says the dimension's formatting was left out

### Requirement: Formatting write protection
A client that does not declare support for conditional formatting SHALL not be able to save a report that uses it, or save over one. The API SHALL answer 409 `unsupported_write_features` and leave the report unchanged.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves a report that has formatting
- **THEN** the save is rejected asking the user to reload, and nothing is lost

### Requirement: Thresholds in percent units
When a column's or crosstab measure's effective format is Percent, including a model default, the editor SHALL take and show number thresholds in percent and descriptions of its rules SHALL use percent; otherwise thresholds SHALL be in the value's own units. The stored threshold SHALL always be the unscaled value.

#### Scenario: Percent model default
- **WHEN** Discount pct has the model default Percent and an editor adds "greater than 10" to its column
- **THEN** the stored threshold is 0.1 and the rule reads "greater than 10%"
