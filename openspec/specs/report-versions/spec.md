# report-versions Specification

## Purpose

Keep past revisions of each report so editors can see what changed, by whom and when, and bring an earlier revision back.

## Requirements

### Requirement: Revisions kept on save
Each save that makes a report revision (create, update, duplicate and restore) SHALL keep that revision's name, description and definition, with who saved it and when. Existing reports SHALL start with their current revision kept. Deleting a report SHALL delete its revisions. A duplicated report SHALL start its own history at revision 1. Moving a report SHALL make no revision.

#### Scenario: Save keeps the earlier revision
- **WHEN** an editor saves revision 3 of a report as revision 4
- **THEN** revisions 3 and 4 are both listed, each with its author and time, and revision 3 still holds the old definition

#### Scenario: New report
- **WHEN** an editor creates a report
- **THEN** its history holds revision 1 by that editor

#### Scenario: Report from before versions
- **WHEN** a report at revision 7 existed before this change
- **THEN** its history lists revision 7 as current, with its last saver and save time

#### Scenario: Duplicate starts fresh
- **WHEN** an editor duplicates a report at revision 5
- **THEN** the copy's history holds only its revision 1

#### Scenario: Move
- **WHEN** an editor moves a report to another folder
- **THEN** its revision and history are unchanged

### Requirement: Current revision always listed
The history SHALL always include the report's current revision, from the report itself, even when no snapshot of it was kept (for example after running an older version for a while). A save SHALL keep a snapshot of the revision it replaces if none was kept.

#### Scenario: Gap after downgrade
- **WHEN** a report was saved as revision 9 by a version without history and is then opened in history
- **THEN** revision 9 is listed as current and can be compared, and the next save keeps revision 9 too

### Requirement: Revision retention
`QUACKUI_REPORT_REVISIONS` (default 50, from 1 to 1000) SHALL limit the revisions kept per report, the current one included. A save that takes a report over the limit SHALL drop its oldest revisions in the same transaction. Lowering the limit SHALL take effect for a report at its next save.

#### Scenario: Oldest revision dropped
- **WHEN** the limit is 3, a report has revisions 1 to 3, and it is saved as revision 4
- **THEN** revisions 2, 3 and 4 are listed and revision 1 is gone

#### Scenario: Restore applies the limit
- **WHEN** the limit is 3, a report has revisions 2 to 4, and revision 2 is restored
- **THEN** revisions 3, 4 and 5 are listed

### Requirement: Revision access
Listing, reading and restoring a report's revisions SHALL need edit on the report. A visible report without edit SHALL get 403 and a hidden one 404, as for other report writes. API tokens SHALL need `reports:read` to list and read revisions and `reports:write` to restore. Revisions SHALL be served like the current definition, with no further redaction.

#### Scenario: Viewer asks for history
- **WHEN** a user who can only view a report requests its revisions
- **THEN** the API answers 403

#### Scenario: Unknown revision
- **WHEN** an editor reads revision 99 of a report that never reached it, or whose revision 99 was dropped
- **THEN** the API answers 404

### Requirement: Revision list
The revision list SHALL return, newest first, each kept revision's number, name, author and time, marking the current one, together with the retention limit. It SHALL NOT include definitions.

#### Scenario: List order
- **WHEN** an editor opens the history of a report at revision 4 with all revisions kept
- **THEN** they see revisions 4 (current), 3, 2 and 1 in that order, and the limit

### Requirement: Revision read
Reading one revision SHALL return its name, description and definition, with saved definitions from older shapes read as the current report is (legacy layouts, columns and tabs upgraded).

#### Scenario: Legacy revision
- **WHEN** an editor reads a revision saved before tabs existed
- **THEN** it comes back as one tab holding its blocks, as the report would open

### Requirement: Compare revisions
Comparing a past revision with the current one SHALL list what differs: name, description, layout, tabs added, removed or renamed, blocks added, removed or changed (with their tab and title or type), report filters and prompts, calculations, and other report settings. Differences only in key order or legacy shape SHALL not count. Identical revisions SHALL show no changes.

#### Scenario: Block removed since
- **WHEN** an editor compares revision 3, which had a chart "Revenue by month", with the current revision that no longer has it
- **THEN** the comparison lists that chart as removed since revision 3

#### Scenario: Nothing changed
- **WHEN** an editor compares a revision whose content equals the current one
- **THEN** the comparison says there are no differences

### Requirement: Restore a revision
Restoring revision N SHALL save its name, description and definition as a new revision, recorded as the restorer's save, given the base revision the editor saw. It SHALL be checked against the model's current version, the restorer's column access and the report's images, with 409 `stale_revision` for an outdated base, 409 `name_taken` for a taken name, and 409 `already_current` for the current revision. A refused restore SHALL change nothing.

#### Scenario: Restore an earlier revision
- **WHEN** an editor restores revision 2 of a report at revision 5
- **THEN** the report is at revision 6 with revision 2's name, description and definition, saved by that editor, and revisions 2 to 5 are still listed

#### Scenario: Field removed from the model
- **WHEN** an editor restores a revision whose table uses a measure the model's current version no longer has
- **THEN** the API answers 400 `invalid_report` naming that measure, and the report stays as it was

#### Scenario: Hidden column
- **WHEN** an editor restores a revision using a column hidden from them that the current revision doesn't use
- **THEN** the API answers 400 `invalid_report` and the report stays as it was

#### Scenario: Someone saved meanwhile
- **WHEN** an editor viewing revision 5 restores revision 2 after someone else saved revision 6
- **THEN** the API answers 409 `stale_revision`

#### Scenario: Restore the current revision
- **WHEN** an editor restores the report's current revision
- **THEN** the API answers 409 `already_current` and nothing changes

### Requirement: Restore and editor compatibility
A restore SHALL NOT be subject to the chart write version or write feature checks that guard saves from an editor, because the server copies a definition it stored. A revision with chart settings the server doesn't support SHALL be refused with 409 `unsupported_chart`; one it cannot read whole SHALL be refused with 409 `unreadable_revision`, as reading it is. Neither is saved partially.

#### Scenario: Revision from a newer version
- **WHEN** an editor restores a revision whose chart settings this server doesn't support
- **THEN** the API answers 409 `unsupported_chart` and nothing changes

#### Scenario: Revision with settings this version doesn't know
- **WHEN** an editor restores a revision with a setting this server's read schema would drop
- **THEN** the API answers 409 `unreadable_revision` and nothing changes

### Requirement: Restore audit
A restore SHALL be audited as `report.restore` with the restored and the new revision numbers.

#### Scenario: Audited restore
- **WHEN** an editor restores revision 2 of a report at revision 5
- **THEN** the audit log has a `report.restore` entry for that report naming revisions 2 and 6

### Requirement: Versions tab
The report's bottom pane SHALL have a Versions tab for users who can edit the report, reachable with `?pane=versions`, listing the kept revisions. Choosing a past revision SHALL show its comparison with the current one, and Restore after confirming. Restore SHALL be unavailable while the builder has unsaved changes. After a restore the report, and the builder if open, SHALL show the restored content; the builder's undo history SHALL start afresh.

#### Scenario: Restore from the Versions tab
- **WHEN** an editor opens Versions, picks revision 2, reviews its changes and confirms Restore
- **THEN** the report shows revision 2's content as the new current revision

#### Scenario: Restore while editing
- **WHEN** an editor in the builder with no unsaved changes restores revision 2 and then edits and saves
- **THEN** the save succeeds on top of the restored revision, and Undo can't go back past the restore

#### Scenario: Unsaved changes
- **WHEN** an editor with unsaved changes picks a past revision
- **THEN** Restore is disabled and says to save or discard the changes first

#### Scenario: Viewer
- **WHEN** a viewer opens a report
- **THEN** there is no Versions tab
