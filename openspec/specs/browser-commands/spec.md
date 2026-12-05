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
