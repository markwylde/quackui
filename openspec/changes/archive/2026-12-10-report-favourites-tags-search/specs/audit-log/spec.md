# Spec Delta

## MODIFIED Requirements

### Requirement: Recorded edits
The system SHALL record creating, updating, restoring, moving, duplicating and deleting reports, and changing a report's tags; creating, renaming, moving and deleting folders; creating, updating and deleting models, schedules and destinations; uploading and deleting sources; adding, editing, testing and deleting Postgres sources; and changing the audit retention. Setting tags that are already the report's tags, and marking and unmarking favourites, SHALL NOT be recorded.

#### Scenario: Report saved
- **WHEN** an editor saves a report
- **THEN** an entry records the editor, the report and its new revision

#### Scenario: Report restored
- **WHEN** an editor restores an earlier revision of a report
- **THEN** an entry records the editor, the report, the restored revision and the new one

#### Scenario: Report moved
- **WHEN** a report moves to another folder
- **THEN** an entry names both folders

#### Scenario: Schedule taken over
- **WHEN** an editor saves a schedule owned by someone else
- **THEN** the entry records that the owner changed

#### Scenario: Report deleted
- **WHEN** a report is deleted
- **THEN** its entries stay, and the deletion entry holds its name and id

#### Scenario: Postgres source edited
- **WHEN** an admin edits a Postgres source's host and password
- **THEN** an entry records the admin, the source and the names of the changed fields, without their values

#### Scenario: Postgres connection test fails
- **WHEN** an admin tests Postgres connection details that fail
- **THEN** a failed entry records the test with its reason category

#### Scenario: Report tags changed
- **WHEN** an editor changes a report's tags from "Finance" to "Finance" and "Monthly"
- **THEN** an entry records the editor, the report and the tags before and after as a change

#### Scenario: Favourite not recorded
- **WHEN** a user stars a report
- **THEN** no audit entry is added
