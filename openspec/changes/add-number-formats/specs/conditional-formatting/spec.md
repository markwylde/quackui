# Spec Delta

## ADDED Requirements

### Requirement: Thresholds in percent units
When a column's or crosstab measure's effective format is Percent, including a model default, the editor SHALL take and show number thresholds in percent and descriptions of its rules SHALL use percent; otherwise thresholds SHALL be in the value's own units. The stored threshold SHALL always be the unscaled value.

#### Scenario: Percent model default
- **WHEN** Discount pct has the model default Percent and an editor adds "greater than 10" to its column
- **THEN** the stored threshold is 0.1 and the rule reads "greater than 10%"
