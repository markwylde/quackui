# Spec Delta

## ADDED Requirements

### Requirement: Report-wide data refresh

The Home ribbon in Editing and Reading SHALL offer **Refresh Data** for the open report. It SHALL reread the connected sources, bypass the result cache, and recalculate every ready block, including crosstab cells and enabled totals. Editing SHALL use the current draft. Reading SHALL use the saved report with its applied prompt answers and current drill state. Refresh SHALL leave saved revisions and run history intact.

#### Scenario: Refresh the unsaved draft

- **WHEN** an editor changes a block's fields and immediately selects **Refresh Data**
- **THEN** refresh uses the new fields without waiting for the ordinary preview debounce, updates the other ready blocks too, and leaves the report unsaved

#### Scenario: Refresh the current reading view

- **WHEN** a reader applies a prompt answer, drills into a block, and then refreshes
- **THEN** fresh queries reflect the applied answer and drill path, return every enabled crosstab total, and update only that report document

#### Scenario: Some blocks are waiting for input

- **WHEN** refresh runs on a report with ready blocks, incomplete blocks, or blocks waiting for required prompt answers
- **THEN** it recomputes the ready blocks and the other blocks keep their setup or prompt messages

#### Scenario: No block can run

- **WHEN** the report has no ready block
- **THEN** the ribbon explains why refresh is unavailable and the report does not get a refresh timestamp

### Requirement: Coordinated refresh results

During refresh the report SHALL keep its previous results visible and show **Refreshing data…**. It SHALL publish completed block outcomes together for the current query inputs. A block with a query error SHALL show the error in place. A batch-wide failure SHALL keep the previous results and show the reason. At most one refresh SHALL run for a given report view at a time.

#### Scenario: One query takes longer

- **WHEN** the table's new result is ready but the chart or a crosstab total is still computing
- **THEN** the report keeps its previous results until the whole refresh succeeds

#### Scenario: A block cannot be recalculated

- **WHEN** an invalid field or a per-query result size error prevents a block from finishing and other blocks succeed
- **THEN** the healthy blocks and the failed blocks' diagnostics appear together, and a crosstab whose cells or totals fail displays the error in place of the entire grid

#### Scenario: The batch fails

- **WHEN** the batch times out, a connected source changes, or another batch-wide failure occurs
- **THEN** the report applies none of the incoming results, explains the failure, and keeps the previous successful refresh time if it still applies

#### Scenario: The combined result is too large

- **WHEN** the batch exceeds its response budget
- **THEN** the report explains the limit, names the largest contributing blocks, and points to filters or row limits as ways to reduce the results

#### Scenario: Refresh during the initial load

- **WHEN** refresh starts before the ordinary previews have finished loading
- **THEN** the previews cannot publish while refresh is pending, and blocks without previous results resume ordinary loading if the batch fails

#### Scenario: The model version changed

- **WHEN** the server rejects refresh because it already has a newer model version
- **THEN** the report reloads the model definition, preserves unsaved edits, and uses the new definition to show any affected fields and prepare the next refresh

#### Scenario: Query inputs change during refresh

- **WHEN** a report edit, applied prompt answer, drill, or model change supersedes the inputs of a pending refresh
- **THEN** the old refresh cannot replace the current results or advance the current view's refresh time

### Requirement: Report refresh timestamp

Live blocks SHALL omit individual computation timestamps and cache labels. The footer SHALL show **Last refresh** for the displayed query inputs when a completed refresh produced at least one fresh block. It SHALL identify any failed block count. Pagination, row caps, column caps, and incomplete-data notices SHALL remain visible where applicable.

#### Scenario: Open a report using cached data

- **WHEN** a report first opens with cached block results from different times
- **THEN** the footer says **Not refreshed yet** and opening the report does not trigger a batch

#### Scenario: Display the completion time

- **WHEN** a refresh completes with fresh block data
- **THEN** one **Last refresh** value in the footer reflects the batch's completion time, and the live blocks show no computation timestamps or cache labels

#### Scenario: No block produced fresh results

- **WHEN** a completed batch produces only block errors
- **THEN** the errors appear in place and the footer explains that zero blocks refreshed without displaying a fresh timestamp

#### Scenario: Change the report after a successful refresh

- **WHEN** the report starts showing results for new query inputs
- **THEN** unchanged blocks keep their refreshed results, and the footer shows **Current view not refreshed** until the displayed inputs match a completed refresh

#### Scenario: Return to refreshed inputs

- **WHEN** a user drills away and then returns to the last refreshed inputs within the open document
- **THEN** the refreshed data and its timestamp return together, without restoring any older cached results

## MODIFIED Requirements

### Requirement: Block problems and freshness

A block whose ordinary query fails SHALL show the reason in place, without affecting other blocks:
- an invalid or incompatible field, naming the field;
- a model that needs review;
- a source that is not ready;
- a timeout;
- a busy server;
- a result that is too large;
- any other failure, with a generic message and a retry.

#### Scenario: Incompatible field

- **WHEN** an editor adds a dimension that no join connects to the block's measure
- **THEN** that block shows the query engine's explanation naming the dimension, and the other blocks still show data

### Requirement: Report document in Reading

Reading SHALL show the report's prompts in a bar above the page (answer, Apply, Reset to default), the page as saved, and the report's model, revision and last save. Run now, Refresh Data, Schedules and, for editors and admins, Edit, Duplicate and Delete SHALL be on the Home tab. Refresh Data SHALL re-query without keeping a run.

#### Scenario: Same layout in both modes

- **WHEN** an editor saves a report with three blocks and switches to Reading
- **THEN** Reading shows the same three blocks in the same places

#### Scenario: Refresh keeps nothing

- **WHEN** a user chooses Refresh Data
- **THEN** the blocks re-query and no new run is listed in History
