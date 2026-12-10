# report-alerts Specification

## Purpose

Lets a schedule watch a number in a report and deliver only when a condition on it is met, without ever mistaking a failure for good news.

## Requirements

### Requirement: Alert definition
A schedule with at least one delivery SHALL optionally have one alert: a table, chart of any type or crosstab block, one of the numeric measures it shows, a comparison (greater than, at least, less than, at most, equal, not equal, between or not between) with its numbers, and a mode of `every_time` or `on_change`. It SHALL be validated when saved.

#### Scenario: Create an alert
- **WHEN** an editor sets "Returns table, Return rate greater than 0.05, on change" on a schedule
- **THEN** it is saved and described in words in the Schedules tab

#### Scenario: Newer chart types
- **WHEN** an editor sets an alert on a gauge's value
- **THEN** it is saved

#### Scenario: Invalid measure
- **WHEN** an alert names a field the block doesn't hold as a numeric measure
- **THEN** the save is refused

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

### Requirement: When an alert delivers
In `every_time` mode the schedule's deliveries SHALL send on each run where the condition is true. In `on_change` mode they SHALL send only when it is true and the last known outcome was false or there was none. `not_evaluated` SHALL leave the last known outcome unchanged. When false or already true, deliveries SHALL be recorded as `not_sent`.

#### Scenario: Stays true
- **WHEN** an `on_change` alert is true on two runs in a row
- **THEN** only the first delivers

#### Scenario: Failure in between
- **WHEN** an `on_change` alert is true, then not evaluated, then true
- **THEN** only the first delivers

#### Scenario: Recovers and fires again
- **WHEN** outcomes are true, false, true
- **THEN** the first and third deliver

#### Scenario: Every time
- **WHEN** an `every_time` alert is true on two runs
- **THEN** both deliver

### Requirement: Alert state belongs to one scope and definition
The last known outcome and any outstanding evaluation notice SHALL apply only while the schedule's owner, the run's row access, the report revision, the alert and the answers are unchanged. A change to any of them SHALL start afresh. A run queued before the schedule was edited SHALL NOT change alert state or send alert messages.

#### Scenario: New owner
- **WHEN** an `on_change` alert was last true for one owner and another user saves the schedule, whose first result is true
- **THEN** it delivers

#### Scenario: Row access changes
- **WHEN** the owner's row access changes without the schedule being edited, and the next result is true
- **THEN** it delivers

#### Scenario: Edited during a run
- **WHEN** the alert is edited while a run is in progress
- **THEN** that run sends no alert message and leaves no last known outcome

### Requirement: Evaluation problems are reported
A `not_evaluated` outcome SHALL send no result data. Deliveries with failure notices on, subject to recipient protection, SHALL get a link-only notice, saying only that the schedule needs attention, when the alert first becomes unevaluable after a known outcome or at its first evaluation, and not again until it has been evaluated. A failed run SHALL produce one notice, not two.

#### Scenario: Repeated errors
- **WHEN** the alert can't be evaluated on three runs in a row
- **THEN** one notice is sent

### Requirement: Alert visibility
Each scheduled run SHALL record its alert, outcome and any reason. The run document, Schedules tab, APIs and browser commands SHALL show an outcome only to users allowed to read that run's results. Manual runs SHALL NOT evaluate alerts or change state. Alert details and matched values SHALL be in messages only where the recipient may get data.

#### Scenario: Different row access
- **WHEN** a viewer whose row filter differs from an alert run's opens the run or the Schedules tab
- **THEN** no outcome, reason or matched value from that run is returned

#### Scenario: Message with data
- **WHEN** an alert fires for a recipient allowed to receive data
- **THEN** the message states the condition and how many values met it, with up to ten of them

#### Scenario: Outside recipient without row security
- **WHEN** an alert fires on a model without row security for a user who may not read the run
- **THEN** their message carries a link and no condition, outcome or values

### Requirement: Alerts on calculations (from add-calculated-fields)
An alert condition SHALL accept a calculated field of a matching role and type wherever it accepts a model field, and SHALL evaluate the calculation as it was saved with the report or model version the run used.

#### Scenario: Margin alert
- **WHEN** an alert fires when Margin % is below 10 and a run's Margin % is 8
- **THEN** the alert delivers, naming Margin %

### Requirement: Alerts on sectioned blocks
Alerts SHALL be offered only for data blocks, on any tab. An alert on a sectioned block SHALL evaluate its returned rows across all sections, including sections past the on-screen limit. A Max rows cut in any section SHALL make the result incomplete.

#### Scenario: Match beyond the shown sections
- **WHEN** the only value over the threshold is in the 150th section of a complete result
- **THEN** the alert is true

#### Scenario: Cut section without a match
- **WHEN** one section's rows were cut by Max rows and no returned value matches
- **THEN** the outcome is `not_evaluated`
