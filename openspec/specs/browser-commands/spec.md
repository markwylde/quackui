# browser-commands Specification

## Purpose

TBD - created by archiving change add-relative-date-filters. Update Purpose after archive.

## Requirements

### Requirement: Period commands
Filter, prompt, run and schedule commands SHALL accept periods, and report commands SHALL read and set the report time zone. Command help SHALL describe the period forms, and inspection SHALL include resolved dates.

#### Scenario: Add a period filter
- **WHEN** an agent adds a "last 7 days" filter and inspects the block result
- **THEN** it sees the resolved start and end dates and zone

### Requirement: Calculation commands
Browser commands SHALL list, validate, create, edit and delete model and report calculations with the interface's permissions, draft, undo and error behaviour. Command help SHALL describe the formula language and give examples of each role.

#### Scenario: Validate before creating
- **WHEN** an agent validates a formula with an unknown reference
- **THEN** it receives the problem and position, and the draft is unchanged

### Requirement: Conditional formatting commands
Browser commands SHALL read, set, reorder and clear highlight rules and colour scales with the editor's validation, permissions and undo. Rendered table inspection SHALL report each shown cell's matched rule and tone.

#### Scenario: Verify a highlight
- **WHEN** an agent adds a rule and inspects the rendered table
- **THEN** it can tell which cells matched the rule

### Requirement: Report content commands
Browser commands SHALL manage and switch tabs, move blocks between tabs, set sections, create and edit text and image blocks, upload images and inspect sectioned results, with the interface's permissions, validation, undo and limits. Block commands given no tab SHALL act on the active tab.

#### Scenario: Build a cover tab
- **WHEN** an agent adds a tab, uploads an image and adds text and image blocks
- **THEN** it receives their ids and the canvas shows them as unsaved draft changes

### Requirement: Commands while a password change is required
While the signed-in session must change its password, every command, including those of the workspace, SHALL be unavailable with code `password_change_required`, except inspecting the session and the sign-in methods, changing the password and signing out.

#### Scenario: Command refused
- **WHEN** a script invokes a user-administration or workspace command in a restricted session
- **THEN** it fails with code `password_change_required` and no request is sent

#### Scenario: Change through commands
- **WHEN** a script changes the password in a restricted session
- **THEN** the desktop window opens and the commands its role allows become available

#### Scenario: Sign out through commands
- **WHEN** a script signs out of a restricted session
- **THEN** the session ends and the sign-in page shows

### Requirement: API token commands
Browser commands SHALL list and revoke the signed-in user's API tokens and, for admins, another user's, with the interface's permissions. No command SHALL create a token or return one.

#### Scenario: Revoke by command
- **WHEN** an agent lists tokens and revokes one
- **THEN** it sees names, access and expiry but no secret, and the token stops working

### Requirement: Audit log commands
Browser commands SHALL list filtered audit entries a page at a time, export them, and read and set retention, for admins only. A command that shortens retention SHALL ask for the same confirmation as the page.

#### Scenario: List refused sign-ins
- **WHEN** an admin's script lists entries of kind sign-in with result failure
- **THEN** it receives those entries and a cursor when more exist

#### Scenario: Viewer
- **WHEN** a viewer's script invokes an audit command
- **THEN** it is refused and no request is sent

#### Scenario: Filter the page
- **WHEN** an admin's script filters the visible audit list by kind
- **THEN** the page and its address show that filter

### Requirement: Password reset commands
Browser commands SHALL request a reset link, reset a password given a link's token, and, for admins, choose the account email destination, with the interface's permissions. No command SHALL return a link or token.

#### Scenario: Request
- **WHEN** a script requests a reset link for any address
- **THEN** it receives no indication of whether an account exists

#### Scenario: Choose the destination
- **WHEN** an admin's script chooses an email destination for account email
- **THEN** listing destinations shows it chosen

### Requirement: Share link commands
Browser commands SHALL list and revoke a report's share links and, for admins, list all links, and read and set the setting, with the interface's permissions. No command SHALL create a link or return its address.

#### Scenario: Revoke by command
- **WHEN** an editor's agent lists a report's links and revokes one
- **THEN** it sees no address, and the link stops working

### Requirement: Value format commands
Browser commands SHALL read and set table column formats, crosstab and chart field formats and model dimension and measure default formats, with every format kind, the editor's validation, permissions and undo. Command help SHALL describe the format kinds and the custom pattern language.

#### Scenario: Set a crosstab measure format
- **WHEN** an agent sets a crosstab measure to Currency EUR and inspects the block
- **THEN** the block's field formats include it and the rendered cells read like `€1,235`

#### Scenario: Invalid pattern
- **WHEN** an agent sets a Custom pattern `0 units`
- **THEN** it receives the problem and the draft is unchanged

### Requirement: Report version commands
Browser commands SHALL list a report's kept revisions, compare one with the current revision, and restore one, with the interface's permissions and checks. Restoring SHALL ask for the same confirmation as the page, and SHALL be refused with `unsaved_changes` while that report's builder has unsaved changes.

#### Scenario: Restore by command
- **WHEN** an editor's agent lists a report's revisions, compares revision 2, restores it and the user confirms
- **THEN** it gets the changes, then the report at a new revision with revision 2's content

#### Scenario: Unsaved changes
- **WHEN** an agent restores a revision of a report whose builder has unsaved changes
- **THEN** the command fails with `unsaved_changes` and nothing changes

#### Scenario: Viewer's agent
- **WHEN** a viewer's agent lists a report's revisions
- **THEN** the command fails as forbidden

### Requirement: User deletion command
Browser commands SHALL let admins read what a user owns and delete the user, transferring their content to a named recipient or deleting it, with the interface's permissions and after the same confirmation as the page.

#### Scenario: Delete with transfer by command
- **WHEN** an agent deletes a user, naming a recipient, and the admin confirms
- **THEN** the user is gone and the recipient holds their reports and schedules

#### Scenario: Delete content by command
- **WHEN** an agent deletes a user and their content, and the admin confirms
- **THEN** the user and their private reports are gone

#### Scenario: Declined
- **WHEN** the admin declines the confirmation
- **THEN** the command fails and the user is unchanged

### Requirement: Embedding commands
Browser commands SHALL let admins list embedding apps and change or delete one, with the interface's permissions. No command SHALL create an app, rotate its secret or return a secret.

#### Scenario: Change origins by command
- **WHEN** an admin's agent lists apps and changes one's origins
- **THEN** it sees no secret, and the next embed page load follows the new origins

#### Scenario: Non-admin
- **WHEN** an editor's agent lists embedding apps
- **THEN** the command fails as not authorised

### Requirement: Drill-through commands
Browser commands SHALL read, set and clear a block's drill-through setting with the editor's validation, permissions and undo. Command help SHALL describe Show rows and Open report.

#### Scenario: Set show rows
- **WHEN** an agent sets Show rows with three columns on a table and reads the block back
- **THEN** it sees the setting with those columns and the default row limit, and undo removes it

#### Scenario: Set open report
- **WHEN** an agent sets Open report on a chart naming another report and reads the block back
- **THEN** it sees the target report id

#### Scenario: Invalid column
- **WHEN** an agent sets Show rows with an unknown field
- **THEN** it receives a problem naming the field, and the draft is unchanged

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

### Requirement: Usage commands
`window.quack` SHALL offer `usage.reports` and `usage.models`, taking an optional window of 7, 30, 90 or 365 days and returning the same rows, window start and recording start as File › Usage. They and `workspace.openFile` for the Usage page SHALL be available only to admins and SHALL report a permission error to anyone else.

#### Scenario: Admin lists unused reports
- **WHEN** an admin's agent invokes `usage.reports` with a 90-day window
- **THEN** it receives each report's views, runs, last-used times and whether it is unused

#### Scenario: Editor tries
- **WHEN** an editor's agent invokes `usage.models` or opens the Usage page with `workspace.openFile`
- **THEN** the call reports a permission error

### Requirement: Query monitoring commands
`window.quack` SHALL offer `queries.status`, returning the same status as File › Queries, and `queries.list`, returning the same rows as the page for a list of `active`, `slowest`, `failing`, `reports` or `models`. Except for `active`, which ignores it, `queries.list` SHALL take an optional window of 24 hours, 7 days or 30 days.

#### Scenario: Admin reads status
- **WHEN** an admin's agent invokes `queries.status`
- **THEN** it receives the slots, active counts, runs and cache state

#### Scenario: Admin finds the slowest queries
- **WHEN** an admin's agent invokes `queries.list` with `slowest` and a 24-hour window
- **THEN** it receives the slowest queries of the last 24 hours with their model, report, duration and SQL

#### Scenario: Admin ranks models
- **WHEN** an admin's agent invokes `queries.list` with `models`
- **THEN** it receives the models ranked by query time over 7 days

### Requirement: Cancelling a query by command
`queries.cancel` SHALL take a query id and, after the same confirmation as the page's Cancel button, given as a pending decision, cancel it. A query that already ended SHALL be reported with code `query_finished`.

#### Scenario: Admin cancels
- **WHEN** an admin's agent invokes `queries.cancel` with the id of a running query and the decision is confirmed
- **THEN** the query is cancelled

#### Scenario: Declined
- **WHEN** the decision is declined
- **THEN** nothing is cancelled

#### Scenario: Already ended
- **WHEN** the query ended before the cancel
- **THEN** the call reports `query_finished`

### Requirement: Query monitoring commands are admin only
`queries.status`, `queries.list`, `queries.cancel` and `workspace.openFile` for the Queries page SHALL be available only to admins and SHALL report a permission error to anyone else.

#### Scenario: Editor tries
- **WHEN** an editor's agent invokes `queries.status` or opens the Queries page with `workspace.openFile`
- **THEN** the call reports a permission error

### Requirement: Favourite and tag commands
On File › Reports, `workspace.filterList` SHALL accept `favourites` (true or false) and `tag` (a tag, or "" for any, ignoring case), SHALL return once the list shows the new filters' results, and `workspace.listState` SHALL report them. Other File lists SHALL reject them.

#### Scenario: Filter favourites by command
- **WHEN** an agent on File › Reports runs `workspace.filterList` with `favourites: true`
- **THEN** the page shows only the person's favourites and `workspace.listState` reports `favourites: true`

#### Scenario: Search then read
- **WHEN** an agent runs `workspace.filterList` with `query: "churn"` and then `workspace.listState`
- **THEN** the ids are the search's results, not the list before searching

#### Scenario: Unsupported filter elsewhere
- **WHEN** an agent on File › Runs runs `workspace.filterList` with `tag: "Finance"`
- **THEN** the command fails with `invalid_input`

### Requirement: Favourite, tag and search report commands
`reports.list` SHALL accept `q` and return each result's match. `reports.setFavourite` and `reports.setTags` SHALL act under the same rules and permissions as the page, return the resulting favourite state or tags, and refresh the visible list and preview.

#### Scenario: Tag by command without edit
- **WHEN** an agent runs `reports.setTags` on a report the person can view but not edit
- **THEN** the command fails with the API's forbidden error and the tags are unchanged

#### Scenario: Star by command
- **WHEN** an agent runs `reports.setFavourite` with `favourite: true` and then `false`
- **THEN** each returns the new state and File › Reports shows the star accordingly
