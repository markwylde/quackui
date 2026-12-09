# Spec Delta

## MODIFIED Requirements

### Requirement: Alert evaluation
Each scheduled run SHALL evaluate its alert on the block's returned results within its Max rows, using the schedule's answers and owner's access. Display limits SHALL NOT reduce what is checked. The condition SHALL be true when the measure in at least one returned row or cell satisfies it, ignoring totals and a chart's "Other" rows. Empty values never satisfy it. A complete result with no satisfying value, including no rows, SHALL be false. Evaluation SHALL not depend on whether the run keeps the rows.

#### Scenario: One row over the line
- **WHEN** a table by country has one country above the threshold
- **THEN** the condition is true

#### Scenario: Block with only a measure
- **WHEN** the block has a single total of 90 and the condition is less than 100
- **THEN** the condition is true

#### Scenario: Match outside the drawing
- **WHEN** the only matching value is in a crosstab column beyond what the viewer draws
- **THEN** the condition is true

#### Scenario: No rows
- **WHEN** the query succeeds completely and returns no rows
- **THEN** the condition is false

#### Scenario: Other is not a category
- **WHEN** a bar chart's only value over the threshold is its "Other" bar
- **THEN** the condition is not true because of it

### Requirement: Unknown is never false
The outcome SHALL be `not_evaluated`, not false, when the run failed, was cancelled or skipped, the alert's block failed or was not run, the alert no longer fits the report or model, or the results were incomplete and no returned value satisfies the condition. A block's own Max rows cutting rows, and a chart combining categories or series into "Other", SHALL count as incomplete. An incomplete result with a satisfying value SHALL be true.

#### Scenario: Block fails
- **WHEN** the alert's block query times out
- **THEN** the outcome is `not_evaluated` with the reason

#### Scenario: Truncated without a match
- **WHEN** the result is truncated and no returned value satisfies the condition
- **THEN** the outcome is `not_evaluated`

#### Scenario: Block removed
- **WHEN** the alert's block has been deleted from the report
- **THEN** the run still runs and the alert is `not_evaluated` as invalid, and the schedule shows that it needs attention

#### Scenario: Other without a match
- **WHEN** a chart with an "Other" bar has no named category satisfying the condition
- **THEN** the outcome is `not_evaluated` as incomplete
