# Browser commands

## Purpose

Allow browser automation to inspect and operate QuackUI in the same live workspace as the person using the tab.

## ADDED Requirements

### Requirement: Discoverable page interface
QuackUI SHALL expose a versioned window.quack with help(), help(commandId) and invoke(commandId, input). The catalog SHALL enumerate all supported commands with stable identifiers and current availability. Detailed help SHALL describe inputs, result shape, examples, prerequisites, effects and reasons for unavailability.

#### Scenario: Discover a command before opening a report
- **WHEN** an agent requests help for tables.add from the home screen
- **THEN** it learns how to discover report and field IDs, the required editing context, the returned block ID, and that the edit remains in the draft.

### Requirement: Full workflow coverage
Every user-facing QuackUI operation SHALL have a discoverable semantic command or documented combination of commands, including inspection of the data and state needed to perform it. Equivalent controls may share one command. Availability SHALL follow the current session, role and document state.

#### Scenario: Manage the workspace
- **WHEN** an agent lists, searches, opens, switches or closes documents, changes mode, adjusts panes or preferences, or inspects selection and messages
- **THEN** it can observe the same workspace state and available choices as the user.

#### Scenario: Prepare a model
- **WHEN** an authorized agent scans or uploads a source, inspects its catalog, drafts a model, reviews inferred fields and joins, changes the definition, validates and saves it
- **THEN** the web workspace reflects each action and exposes the resulting model ID and version for report creation.

#### Scenario: Read and design reports
- **WHEN** an agent creates, opens, duplicates or deletes a report, configures tables, charts or crosstabs, changes layout, fields, formatting, filters or prompts, or previews, queries and drills into results
- **THEN** it can discover inputs and inspect the same resulting documents, block properties, results and problems available through the interface.

#### Scenario: Manage runs and schedules
- **WHEN** a permitted agent starts a run with prompt answers, inspects history, reads results or cancels an eligible run, or previews, creates, updates, enables, disables or deletes a schedule
- **THEN** it can inspect the resulting IDs and status, schedules follow the existing timing and revision semantics, and run details identify the executed report revision and model version.

#### Scenario: Manage an account and users
- **WHEN** an agent signs in, inspects account or sample status, changes its password, signs out, or invokes user administration
- **THEN** the same session transitions, role checks and last-admin protections apply as in the web interface.

### Requirement: Shared editor state
Document commands SHALL act on the identified live document. Draft editing, reading, selection, validation, undo, redo, save and discard SHALL follow the editor's own semantics. A successful draft edit SHALL be observable through both UI and command inspection before the next awaited command acts on it.

#### Scenario: Interleave human and agent edits
- **WHEN** a person makes an unsaved edit and an agent adds a table with ordered field IDs to that report
- **THEN** the canvas shows both edits, one UI undo removes only the table, and persistence occurs on explicit save.

#### Scenario: Target changes before dispatch
- **WHEN** an edit targets a document that is no longer active at commit time
- **THEN** the call returns a context error and both documents retain their contents.

#### Scenario: Preserve dirty work
- **WHEN** a transition needs a save or discard decision
- **THEN** the agent can inspect and resolve the same choices as the user, and the draft survives cancellation or a stale-revision save failure.

### Requirement: Observable outcomes and access controls
Invocation SHALL return an awaitable structured success or failure with stable error codes. Long-running jobs SHALL return an inspectable handle. Commands SHALL enforce existing access, validation and confirmation rules, including on direct invocation. Inspection and diagnostics SHALL exclude passwords, cookies and CSRF secrets.

#### Scenario: Direct call by a viewer
- **WHEN** a viewer invokes a restricted mutation by its known command ID
- **THEN** the call reports a permission error and no mutation is applied.

#### Scenario: Invalid table input
- **WHEN** a table command contains an unknown field ID
- **THEN** the call identifies the invalid input and leaves the draft and undo history intact.

### Requirement: Explicit targets and atomic draft edits
Editor mutations SHALL require the active docId and explicit identifiers for existing target parts. A mutation SHALL preserve unrelated selection, allocate IDs and check limits against the latest draft atomically, and create one independent undo step per effective command. Workspace inspection SHALL provide the identifiers needed for targeting.

#### Scenario: Simultaneous inserts near the block limit
- **WHEN** two inserts compete for the last free block slot
- **THEN** exactly one succeeds with the committed block ID and the other reports the limit without changing history.

#### Scenario: Selection changes during an edit
- **WHEN** a person selects another column before a targeted formatting command commits
- **THEN** the named column receives the format and the person's current selection remains selected.

#### Scenario: Independent undo for metadata
- **WHEN** an agent renames a report immediately after the user types in its name
- **THEN** one undo restores the user's last typed value.

### Requirement: Resolvable decisions
Commands requiring a UI choice SHALL promptly return a pending operation ID. Inspection SHALL expose its current decision ID, target, effects and allowed choices. Either the caller or the user SHALL be able to answer the displayed decision exactly once. Concurrent decisions SHALL remain independently resolvable in order.

#### Scenario: Delete alongside an unsaved transition
- **WHEN** an agent requests a deletion requiring confirmation while another choice is open
- **THEN** the deletion queues, the first choice remains answerable, and deletion occurs only after an explicit affirmative answer to its own decision.

#### Scenario: Save conflict
- **WHEN** a save hits a stale revision
- **THEN** its error identifies the conflict and the recovery decision. Keeping the draft preserves edits and explicitly choosing reload replaces them with the saved revision.

### Requirement: Current preview results
A read requesting results for the current draft SHALL await the matching preview or return an identified pending, superseded or failed outcome.

#### Scenario: Read immediately after changing a filter
- **WHEN** the canvas still displays the preceding preview while the new filter is being applied
- **THEN** the read never presents the preceding rows as results for the new filter.

### Requirement: Report and model document readiness
Successful browser transitions to a report or model SHALL resolve after the requested active view binds its commands. Pending user decisions SHALL retain their existing operation handle. Load errors, a replaced target and readiness timeouts SHALL return structured failures.

#### Scenario: Open a report and edit immediately
- **WHEN** an agent awaits report creation or switches an open report to Editing
- **THEN** it can immediately inspect fields and edit the returned document without polling help.

### Requirement: Self-contained authoring help
Report authoring help SHALL include machine-readable result shapes, references to commands that supply IDs, and units and limits for layout coordinates.

#### Scenario: Place a block by using command help
- **WHEN** an agent reads help for block geometry
- **THEN** it can determine the free-form page width, grid limits, and the command that returns block IDs.

### Requirement: Atomic report edit groups
A grouped edit SHALL apply its ordered steps to the active report draft and validate the resulting definition before committing. A valid group SHALL create one undo entry. Failure SHALL preserve the draft, selection and history.

#### Scenario: A group includes an invalid field
- **WHEN** a group changes the name and adds a chart containing an unknown field ID
- **THEN** it returns validation details and neither edit appears.

### Requirement: Rendered table inspection
The Reading view SHALL provide browser-side measurements of rendered tables and crosstabs by block ID. It SHALL identify overflowing axes and the number of rendered and fully visible rows.

#### Scenario: Query results exceed the table viewport
- **WHEN** the last row requires scrolling
- **THEN** rendered inspection reports vertical overflow and fewer fully visible rows than rendered rows.
