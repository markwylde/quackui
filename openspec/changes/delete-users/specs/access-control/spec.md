## MODIFIED Requirements

### Requirement: Folder management
Only admins SHALL create, rename or delete top-level shared folders, and move any shared folder. An editor SHALL be able to create a subfolder in a folder they can edit, and to rename or delete a folder below the top level when they can edit its parent. Within their own My reports, a user with the editor role SHALL manage subfolders; nobody SHALL rename, move or delete a My reports root, which goes only with its user.

#### Scenario: Editor of a top-level folder
- **WHEN** an editor with edit on top-level "Sales" tries to delete "Sales" itself
- **THEN** the API answers 403, while they can create and delete "Sales/Q1"

#### Scenario: Grant on a subfolder only
- **WHEN** an editor has edit on "HR/Public" and none on "HR"
- **THEN** they can create folders inside Public but cannot rename or delete Public

#### Scenario: User deleted
- **WHEN** an admin deletes a user
- **THEN** that user's My reports root is gone, after its contents were transferred or deleted

### Requirement: Private folders
Every user SHALL have a **My reports** folder, which MAY contain subfolders. Only its owner and admins SHALL see it and its contents. It SHALL NOT take grants. Disabling a user SHALL keep their private reports, which admins MAY move. Deleting a user SHALL transfer their private reports to another user's My reports or delete them.

#### Scenario: Another editor
- **WHEN** an editor requests a report in a colleague's My reports by its URL
- **THEN** the API answers 404

#### Scenario: Admin
- **WHEN** an admin browses users' private folders, including a disabled user's
- **THEN** they can open, change, move and delete the reports in them

#### Scenario: Transferred
- **WHEN** a deleted user's reports are transferred to an editor
- **THEN** only that editor and admins see them

### Requirement: Schedule ownership
Every schedule SHALL have an owner: the user who last created or saved it, including enabling or disabling it, or the user it was transferred to when its owner was deleted. When a turn fires, and again when its run executes, the owner the turn fired under SHALL be active and able to edit the report's schedules: editor role or higher, edit on the folder and use of the model. Otherwise the run SHALL be `failed` with `owner_unavailable` before any query, and the schedule SHALL stay saved.

#### Scenario: Owner disabled
- **WHEN** a schedule fires after its owner was disabled
- **THEN** no query runs, a failed run gives `owner_unavailable`, and the schedule is flagged

#### Scenario: Owner reduced to view
- **WHEN** the owner's folder grant is reduced from edit to view while a scheduled run is queued
- **THEN** that run is `failed` with `owner_unavailable` and records no results

#### Scenario: Take ownership
- **WHEN** a user who can edit the report's schedules saves the flagged schedule
- **THEN** that user becomes its owner and later turns run

#### Scenario: Owner deleted with transfer
- **WHEN** a schedule's owner is deleted and their content transferred to an editor who can edit the report
- **THEN** the editor owns the schedule and its later turns run as them
