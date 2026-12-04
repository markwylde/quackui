## ADDED Requirements

### Requirement: User deletion
Admins SHALL be able to delete another user's account, in a request that accepts no API token. Before deleting, an admin SHALL be able to read what the user owns: reports and folders in their My reports, schedules they own, API tokens and share links. An admin SHALL NOT delete their own account. Deleting an unknown user SHALL return 404.

#### Scenario: Delete a user
- **WHEN** an admin deletes an editor
- **THEN** the account is gone, its sessions and API tokens return 401, and its email can be used for a new account

#### Scenario: Own account
- **WHEN** an admin tries to delete their own account
- **THEN** the request is rejected with 409 and nothing changes

#### Scenario: Summary
- **WHEN** an admin asks what a user with two private reports in one subfolder and a schedule on a shared report owns
- **THEN** the answer counts 2 reports, 1 folder and 1 schedule

#### Scenario: Not an admin
- **WHEN** an editor tries to delete a user
- **THEN** the response is 403

#### Scenario: With an API token
- **WHEN** an admin's API token is used to delete a user
- **THEN** the request is refused and nothing changes

### Requirement: Transferring a deleted user's content
An admin deleting a user SHALL be able to transfer the user's content to another active user with the editor role or higher. The user's My reports reports and subfolders SHALL move, keeping ids, revisions, schedules and runs, into a new subfolder "Transferred reports" of the recipient's My reports, numbered when the name is taken. Every schedule the user owned, on any report, SHALL become the recipient's. An empty My reports SHALL add no folder.

#### Scenario: Transfer
- **WHEN** an admin deletes a user and transfers their content to an editor
- **THEN** the editor's My reports holds a subfolder with the user's reports and subfolders, and the editor owns the user's schedules, which run with the editor's access

#### Scenario: Invalid recipient
- **WHEN** the chosen recipient is the user being deleted, a viewer, disabled or unknown
- **THEN** the request is rejected with 400 and nothing changes

#### Scenario: Folder name taken
- **WHEN** the recipient already has a "Transferred reports" subfolder
- **THEN** the new subfolder is "Transferred reports (2)" and both are kept

#### Scenario: Tree too deep
- **WHEN** the user's My reports is already 10 folders deep, so the moved tree would be 11
- **THEN** the request is rejected with 400 `folder_too_deep` and nothing changes

#### Scenario: Recipient can't use a model
- **WHEN** a transferred report is on a model the recipient can't use
- **THEN** the report still moves, the recipient sees it only once granted use of the model, and admins see it as before

#### Scenario: Alert after transfer
- **WHEN** a transferred schedule has an `on_change` alert that was last true
- **THEN** its alert state starts afresh under the recipient

### Requirement: Deleting a deleted user's content
An admin deleting a user SHALL be able to delete the user's content instead. The reports and subfolders in the user's My reports SHALL be deleted, with their schedules, runs, revisions and share links, and every schedule the user owned on other reports SHALL be deleted, cancelling its unsent deliveries. Deleted schedules SHALL not fire again.

#### Scenario: Delete content
- **WHEN** an admin deletes a user and their content
- **THEN** their private reports and the schedules they owned on shared reports are gone, and shared reports themselves are unchanged

### Requirement: Runs and deliveries of a deleted user
Deleting a user SHALL cancel their queued and running runs, whether they requested them or the runs execute as them, whichever choice is made for content. Unsent deliveries the user sent SHALL not be sent. The user's email address SHALL be removed from every schedule delivery's recipients, and unsent deliveries to it SHALL be cancelled. An email delivery left with no recipients SHALL be removed from its schedule.

#### Scenario: Queued run
- **WHEN** a user with a queued manual run is deleted
- **THEN** the run is `cancelled` and executes no query

#### Scenario: Address in a schedule
- **WHEN** a deleted user's address is a recipient of a colleague's schedule
- **THEN** later runs of that schedule do not send to it

#### Scenario: Only recipient
- **WHEN** a deleted user's address was the only recipient of a schedule's email delivery
- **THEN** that delivery is removed from the schedule and the schedule's other deliveries are unchanged

### Requirement: Personal data of a deleted user
Deleting a user SHALL remove their account, sessions, API tokens, share links they created, single sign-on identities, group memberships, attribute values, reset links and failed sign-in records. Runs, revisions, deliveries and other history SHALL remain, with links to the user cleared and the user's name and email in run logs and delivery history replaced by "Deleted user".

#### Scenario: History kept
- **WHEN** a user who saved a shared report revision, sent a delivery and cancelled a run is deleted
- **THEN** the revision, the delivery and the run log remain, and none names the user or holds their email

## MODIFIED Requirements

### Requirement: Last admin protection
The system SHALL prevent any action that would leave no active admin, including when several such actions run concurrently.

#### Scenario: Demote last admin
- **WHEN** the only active admin tries to change their own role to editor or disable themselves
- **THEN** the request is rejected with 409

#### Scenario: Concurrent demotion
- **WHEN** the two remaining active admins simultaneously disable each other
- **THEN** exactly one request succeeds and the other is rejected with 409

#### Scenario: Concurrent deletion
- **WHEN** the two remaining active admins simultaneously delete each other
- **THEN** exactly one request succeeds and the other is rejected with 409

#### Scenario: Break-glass admin deleted
- **WHEN** password sign-in is for admins only and an admin without a password deletes the only other active admin with one
- **THEN** the request is rejected with 409
