# access-control Specification

## Purpose

Controls which users can see and change reports and use models, through groups, folders and grants, with global roles as the upper limit.

## Requirements

### Requirement: Groups
Admins SHALL be able to create, rename and delete groups and to add and remove their members. Group names SHALL be unique ignoring case. A user MAY belong to any number of groups. Deleting a group SHALL remove its memberships and grants. Non-admins SHALL get 403 from group management.

#### Scenario: Membership grants access
- **WHEN** an admin adds a viewer to "Finance", which has view on a folder and use of its reports' model
- **THEN** the viewer's next request shows that folder's reports, without signing in again

#### Scenario: Delete a group
- **WHEN** an admin confirms deleting "Finance"
- **THEN** members keep their accounts and lose any access they had only through Finance

### Requirement: Everyone group
A built-in group **Everyone** SHALL include every user, including users created later. It SHALL NOT be renamed or deleted, and its membership SHALL NOT be edited. It MAY receive grants like any group.

#### Scenario: New user
- **WHEN** an admin creates a user while Everyone has view on a folder
- **THEN** the new user has view on that folder without further setup

### Requirement: Folders
Shared folders SHALL form a tree, and every report SHALL be in exactly one folder. Sibling folder names SHALL be unique ignoring case. A tree SHALL be at most 10 folders deep, counting its root; a create or move that would exceed this SHALL get 400 `folder_too_deep`. Only an empty folder SHALL be deleted. A folder SHALL NOT be moved into itself or its descendants.

#### Scenario: Delete a folder with content
- **WHEN** a user deletes a folder that contains a report or subfolder
- **THEN** the API answers 409 `folder_not_empty`, even when the user cannot see that content, and names none of it

#### Scenario: Cycle
- **WHEN** an admin moves a folder into one of its own subfolders
- **THEN** the request is rejected and the tree is unchanged

#### Scenario: Too deep
- **WHEN** a user creates a folder inside a folder at the tenth level
- **THEN** the API answers 400 `folder_too_deep`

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

### Requirement: Folder grants
Admins SHALL be able to grant a group **view** or **edit** on a shared folder. Grants SHALL be inherited by all descendants. A user's access to a folder SHALL be the highest level granted to any of their groups on it or an ancestor. Grants SHALL only add access. A user who can see a folder but not its parent SHALL see it listed without the names or contents of ancestors they cannot see.

#### Scenario: Inherited and combined
- **WHEN** one of a user's groups has view on "Sales" and another has edit on "Sales/EMEA"
- **THEN** they have view on Sales and its other descendants, and edit on EMEA and below

#### Scenario: Only a subfolder
- **WHEN** a user has a grant only on "HR/Public"
- **THEN** they see "Public" as a top entry and learn nothing about "HR" or its other contents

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

### Requirement: Model use grants
Admins SHALL be able to grant groups **use** of a model. A user SHALL be able to see, read and query a model only when they are an admin or belong to a group with use of it. A newly created model SHALL have no grants. Saving a new model version SHALL keep its grants.

#### Scenario: New model
- **WHEN** an admin saves a new model and grants nothing
- **THEN** editors and viewers do not see it in any list, and its URL answers 404

### Requirement: Effective report permissions
A user SHALL **view** a report only with view or edit on its folder and use of its model. A user SHALL **edit** it only with the editor role or higher, edit on its folder and use of its model. Owning a private folder SHALL count as edit on it. Admins SHALL have full access. Roles SHALL cap grants.

#### Scenario: Folder but no model
- **WHEN** a user has edit on a folder but no use of a report's model
- **THEN** that report is not listed for them and its URL answers 404

#### Scenario: Viewer with an edit grant
- **WHEN** a viewer's group has edit on a folder
- **THEN** the viewer can view its reports, and write requests answer 403

### Requirement: Creating and moving reports
Creating or duplicating a report SHALL need the editor role, edit on the target folder and use of the model. Duplicating SHALL also need view of the original. A duplicate that names no folder SHALL go to the original's folder if the caller can edit it, and otherwise to My reports. Moving a report SHALL need edit on the report and on the target folder. A move SHALL keep the report's id, revision, revision history, schedules and runs, and SHALL change who can access them at once.

#### Scenario: Publish a private report
- **WHEN** an editor moves a report from My reports to a folder they can edit
- **THEN** users with view on that folder and use of the model can open it and its runs, and those with edit can see its history

#### Scenario: Duplicate from a view-only folder
- **WHEN** an editor duplicates a report they can only view
- **THEN** the copy can go only to folders they can edit, defaulting to My reports

#### Scenario: Duplicate without naming a folder
- **WHEN** a client duplicates a report with no request body and can edit the report's folder
- **THEN** the copy is created in that same folder

### Requirement: Hidden items look missing
An endpoint that requires a global role SHALL answer 403 to any caller without it, before looking up any item, so the answer is the same for hidden and unknown ids. For other callers, a request naming a folder, report, model, source, run or schedule they cannot view SHALL answer 404 with the same body as for an unknown id. A visible item with an action they may not perform SHALL answer 403. Lists, counts, search and name-conflict errors SHALL NOT reveal hidden items.

#### Scenario: Guessed id
- **WHEN** an editor reads, updates or runs a report they cannot view
- **THEN** each request answers 404

#### Scenario: Missing role
- **WHEN** a viewer sends a save for a hidden report, and again for an unknown id
- **THEN** both requests answer 403 with the same body

#### Scenario: Filtering by a hidden id
- **WHEN** a user lists runs filtered by the id of a report they cannot view, or by an unknown id
- **THEN** both requests answer 200 with an empty list

#### Scenario: Same name in a private folder
- **WHEN** a user creates "Salaries" in a folder while another user has "Salaries" in My reports
- **THEN** the create succeeds

### Requirement: Access changes apply immediately
Access SHALL be evaluated on each request from current grants and memberships, including for cached query results. A queued manual run SHALL check its requester's access when it starts and, without it, SHALL fail with `access_denied` before any query. The web app SHALL replace an open document with a not-found message and discard its data when a request for it is refused as not found.

#### Scenario: Cached result
- **WHEN** a user's model use is revoked and they repeat a query whose result is cached
- **THEN** the API answers 404

#### Scenario: Revoked before a run starts
- **WHEN** a requester loses view while their manual run is queued
- **THEN** the run is `failed` with `access_denied` and records no results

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

### Requirement: Run principal
Every run SHALL record the user it executes as: the requester for a manual run, and the schedule's owner at firing time for a scheduled run. Changing a schedule's owner or deleting the schedule SHALL NOT change the principal of a run already fired. The Schedules tab SHALL show each owner and flag one who cannot run the schedule, and saving another user's schedule SHALL warn that ownership will change.

#### Scenario: Ownership changes while queued
- **WHEN** another user saves a schedule while its fired run is queued
- **THEN** the queued run still executes as the previous owner, subject to the previous owner's access

### Requirement: Upgrade keeps existing access
Upgrading SHALL create a top-level folder **Shared** with edit granted to Everyone, move every existing report into it, and grant Everyone use of every existing model. Each existing schedule SHALL be owned by its last saver, or else its creator. A schedule whose owner is missing or cannot edit its schedules SHALL fail with `owner_unavailable` until saved. Shared SHALL then behave as an ordinary folder.

#### Scenario: Upgrade
- **WHEN** an installation with reports and models upgrades
- **THEN** each user can open, run and change the same reports as before

#### Scenario: Last saver since demoted
- **WHEN** a schedule's last saver is a viewer at upgrade time
- **THEN** its next turn fails with `owner_unavailable` until an eligible user saves it

### Requirement: Access administration screens
Admins SHALL manage groups and members under File › Groups, folder grants from a folder's **Permissions** action, and model use from a model's **Permissions** action. A folder's Permissions SHALL show inherited grants and where they come from. Reports, models and run screens SHALL offer only actions the user may perform. Browser commands SHALL offer the same operations under the same permissions.

#### Scenario: Inherited grant
- **WHEN** an admin opens Permissions on a subfolder
- **THEN** inherited grants are listed as read-only with the folder that grants them

#### Scenario: View-only user
- **WHEN** an editor with only view opens a report
- **THEN** Edit, Delete and Move are absent, and opening its edit URL shows a not-authorised message
