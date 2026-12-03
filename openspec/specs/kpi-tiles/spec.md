# kpi-tiles Specification

## Purpose

Let report authors show a headline number as a compact KPI tile with its target, its change against an earlier period and an at-a-glance status.

## Requirements

### Requirement: KPI blocks
Editors SHALL be able to add a KPI block to a report from the same places as tables, charts and crosstabs. A KPI block SHALL show exactly one measure as a single value over all rows its filters allow, labelled with the measure's name and formatted with the block's value format or, without one, the measure's model format. A KPI block without a measure SHALL be incomplete and SHALL NOT query.

#### Scenario: Headline value
- **WHEN** an editor adds a KPI block and drops the Revenue measure on it
- **THEN** the block shows the total revenue for the report's filters as one formatted value with "Revenue" as its label

#### Scenario: No measure
- **WHEN** a KPI block has no measure
- **THEN** the builder says it still needs a measure and no query runs for it

#### Scenario: Dimension dropped
- **WHEN** an editor drops the Customer dimension on a KPI block's value
- **THEN** the KPI shows Customer's count, as value zones aggregate dimensions; a dimension with no aggregation is refused

#### Scenario: Value format
- **WHEN** the KPI's value format is Currency (GBP) with 0 decimals and the value is 1234.5
- **THEN** it shows as £1,235

#### Scenario: Masked measure
- **WHEN** column security masks the KPI's measure for the viewer
- **THEN** the value shows as masked and the target percentage and change show "—"

### Requirement: KPI target
A KPI block SHALL optionally have a target, either a fixed number or another measure. With a target the tile SHALL show the target and the value as a percentage of it. A fixed target SHALL use the value's format and a measure target that measure's format. When the target is zero, empty or masked the percentage SHALL show "—".

#### Scenario: Fixed target
- **WHEN** a KPI shows 80 and has a fixed target of 100
- **THEN** it shows the target 100 and 80% of target

#### Scenario: Measure target
- **WHEN** a KPI's target is the Budget measure and Revenue is 120 against a budget of 100
- **THEN** it shows the budget 100 and 120% of target

#### Scenario: Zero target
- **WHEN** the target is 0
- **THEN** the tile shows the target and "—" for the percentage

### Requirement: KPI period comparison
A KPI block SHALL optionally compare with an earlier period: a date dimension, an optional current period from the relative periods filters offer, and "the period before" or "the same period a year earlier". The value SHALL cover only the current period. The comparison value SHALL use the same filters with every period filter on that dimension shifted, resolved on the server with the same clock and time zone.

#### Scenario: Month on month
- **WHEN** a KPI compares This month on Order date with the period before, and today is 2026-03-15 in the report's time zone
- **THEN** the value covers 2026-03-01 to 2026-03-31 and the comparison 2026-02-01 to 2026-02-28

#### Scenario: Partial period
- **WHEN** the current period is Month to date and today is 2026-03-31
- **THEN** the comparison covers 2026-02-01 to 2026-02-28

#### Scenario: Quarter end clamps
- **WHEN** the current period is Quarter to date, compared with the period before, and today is 2026-05-31
- **THEN** the comparison covers 2026-01-01 to 2026-02-28

#### Scenario: Year on year
- **WHEN** the current period is Quarter to date, compared with the same period a year earlier, and today is 2026-05-10
- **THEN** the comparison covers 2025-04-01 to 2025-05-10

#### Scenario: Leap day a year earlier
- **WHEN** the current period is Today, compared a year earlier, and today is 2028-02-29
- **THEN** the comparison covers 2027-02-28

#### Scenario: Rolling days
- **WHEN** the current period is Last 7 days ending 2026-03-15, compared with the period before
- **THEN** the comparison covers 2026-03-02 to 2026-03-08

#### Scenario: Previous unit
- **WHEN** the current period is Previous month on 2026-03-15, compared with the period before
- **THEN** the value covers February 2026 and the comparison January 2026

#### Scenario: Weeks a year earlier
- **WHEN** the current period is This week and the comparison is a year earlier
- **THEN** the comparison is the Monday-to-Sunday week 52 weeks earlier

#### Scenario: Follows the report's period prompt
- **WHEN** a KPI compares on Order date with no period of its own, the report has a period prompt on Order date answered "This quarter", and the comparison is the period before
- **THEN** the value covers this quarter and the comparison the previous quarter

#### Scenario: Fixed range
- **WHEN** a report filter on Order date is the range 2026-03-01 to 2026-03-10 and the comparison is the period before
- **THEN** the comparison covers the 10 days before, 2026-02-19 to 2026-02-28

#### Scenario: No period to shift
- **WHEN** a KPI compares on Order date but no period applies to Order date
- **THEN** the block shows that the comparison needs a period on Order date and shows no comparison

#### Scenario: Fixed date filter
- **WHEN** a report filter on Order date is "between 2026-03-01 and 2026-03-31" (not a period) and a KPI compares on Order date
- **THEN** the block shows that the comparison can't move that filter back and shows no comparison

#### Scenario: Sectioned by the comparison date
- **WHEN** a tab is sectioned by Order date and holds a KPI comparing on Order date
- **THEN** sections come from the current period's dates only

#### Scenario: Other filters still apply
- **WHEN** the report has a Region = North filter and the KPI compares with the period before
- **THEN** both the value and the comparison are for North only

### Requirement: KPI change and status
With a comparison the tile SHALL show the earlier value, the change and the change in percent of the earlier value, in the value's format and as a percentage. An up or down cue SHALL show the direction and a tone SHALL show whether it is good, by the block's "higher is better" or "lower is better" setting (higher by default). Cues SHALL NOT rely on colour alone. An empty or masked earlier value SHALL show "—" for the change, and an earlier value of 0 "—" for the percentage.

#### Scenario: Growth is good
- **WHEN** the value is 110, the earlier value is 100 and higher is better
- **THEN** the tile shows +10 and +10.0% with an up cue in the positive tone

#### Scenario: Lower is better
- **WHEN** a KPI of Returns has lower is better and returns rose from 10 to 12
- **THEN** the tile shows an up cue in the negative tone

#### Scenario: No earlier data
- **WHEN** the earlier period has no rows for a Sum measure
- **THEN** the tile shows the earlier value as empty and "—" for the change

### Requirement: KPI highlight rules
Editors SHALL be able to give a KPI's value up to 10 ordered highlight rules with the same conditions, tones, bold and icon cues, validation and theme behaviour as table highlight rules. The first matching rule SHALL style the value. Colour scales SHALL NOT be offered for a KPI.

#### Scenario: Below target highlight
- **WHEN** a KPI has the rule "below 1000: negative, bold" and the value is 900
- **THEN** the value is shown bold in the negative tone

#### Scenario: Invalid rule
- **WHEN** a save puts a rule with neither bold nor an icon on a KPI
- **THEN** it is rejected with `invalid_report`, naming the block

#### Scenario: Scale refused
- **WHEN** a save gives a KPI's formatting a colour scale
- **THEN** it is rejected with `invalid_report`

### Requirement: KPI validation
Saving a report SHALL reject a KPI block whose measure, target measure or comparison field is not in the model or the report's calculations, whose value or target measure is not a measure, whose comparison field is not a date dimension, or whose comparison period is not a relative period filters offer. Each problem SHALL name the block. Fields a KPI uses SHALL count as in use.

#### Scenario: Comparison on a text field
- **WHEN** a save sets a KPI comparison on the Region dimension
- **THEN** it is rejected with `invalid_report`, naming the block

#### Scenario: Unknown target
- **WHEN** a KPI's target measure is removed from the model
- **THEN** the report shows a problem on that block and it does not query

#### Scenario: Comparison field in use
- **WHEN** a report calculation is a KPI's comparison field and the editor deletes the calculation
- **THEN** the builder says the KPI uses it

### Requirement: KPI blocks in sections
A KPI block on a sectioned tab SHALL show one value, and its target and comparison, per section. A section value present only in a KPI's comparison SHALL still form a section, where the KPI shows an empty value against its earlier value.

#### Scenario: One tile per region
- **WHEN** a tab is sectioned by Region and holds a Revenue KPI with a comparison
- **THEN** each region's section shows that region's revenue, target and change

#### Scenario: Region with no sales this period
- **WHEN** West had sales last month but none this month
- **THEN** a West section shows the KPI with an empty value and last month's value

### Requirement: KPI blocks in runs
A run SHALL store a KPI block's current and comparison results as separate queries, and the run's period dates SHALL include the comparison's resolved dates. Opening the run SHALL show the tile as it was at run time.

#### Scenario: Run of a KPI
- **WHEN** a manual run includes a KPI comparing This month with the period before
- **THEN** the run's details list the KPI's main and comparison queries and both periods' dates, and the run shows the tile with its stored values

### Requirement: KPI alerts
A schedule alert SHALL be able to watch a KPI's measure or target measure in its current value. An empty value SHALL meet no condition, as a block with no rows does; a masked value SHALL leave the alert not evaluated.

#### Scenario: Revenue below threshold
- **WHEN** an alert watches a Revenue KPI for "less than 1000" and the run's value is 900
- **THEN** the alert matches

#### Scenario: Empty value
- **WHEN** an alert watches a Revenue KPI for "less than 1000" and no rows match the KPI's filters
- **THEN** the alert is false

### Requirement: KPI blocks in exports
CSV and XLSX exports SHALL hold a KPI block as one row, or one row per section after the section column, with a column named after the measure and, when set, Target, % of target, Previous, Change and Change %, with values as numbers. PDF and print SHALL draw the tile as it appears on screen.

#### Scenario: KPI in XLSX
- **WHEN** a user exports a report with a Revenue KPI that has a target and a comparison
- **THEN** its sheet has one row with numeric Revenue, Target, % of target, Previous, Change and Change %

#### Scenario: KPI in PDF
- **WHEN** a user exports the report as PDF
- **THEN** the KPI tile appears with its value, target and change

### Requirement: KPI write protection
Saving a report that contains a KPI block SHALL require the client to declare the `kpiTiles` write feature, so that older clients cannot drop KPI blocks they don't understand.

#### Scenario: Old client
- **WHEN** a client that does not declare `kpiTiles` saves a report that has or had a KPI block
- **THEN** the save is rejected with `unsupported_write_features`, listing `kpiTiles`
