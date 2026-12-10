# audit-log Specification

## Purpose

Lets admins review who signed in, changed access, edited content, exported data or had it delivered, and decide how long that history is kept.

## Requirements

### Requirement: Recorded sign-ins
The system SHALL record successful and refused password and single sign-on sign-ins, sign-outs, password changes and single sign-on linking. A refused sign-in SHALL record the email entered or claimed and a reason, with no change to what the person signing in sees. Attempts answered with 429, and callbacks that match no pending sign-in, SHALL NOT be recorded.

#### Scenario: Password sign-in
- **WHEN** a user signs in with their password
- **THEN** an entry records the user, the method, the IP address and the time

#### Scenario: Wrong password
- **WHEN** a sign-in with a wrong password is refused
- **THEN** a failed sign-in entry records the email entered and the reason, with no actor, and the response is the same generic message as before

#### Scenario: Unknown email
- **WHEN** a sign-in for an email with no account is refused
- **THEN** a failed sign-in entry records the email entered

#### Scenario: Rate limited
- **WHEN** an attempt is answered with 429
- **THEN** no entry is recorded

#### Scenario: Refused single sign-on
- **WHEN** a single sign-on callback for a pending sign-in is refused
- **THEN** a failed sign-in entry records the reason and, when the provider gave one, the email

#### Scenario: Refusal can't be recorded
- **WHEN** the entry of a refused sign-in can't be stored
- **THEN** the refusal is answered as usual and the problem is logged

#### Scenario: Claimed email of another account
- **WHEN** a refused single sign-on claims an email that belongs to an account it isn't linked to
- **THEN** the entry holds the claimed email and not that account's id

#### Scenario: First single sign-on
- **WHEN** a single sign-on sign-in creates an account
- **THEN** one entry records the account's creation by the system and another the sign-in

### Requirement: Recorded permission changes
The system SHALL record creating users, changing their role or disabled state, resetting their password, creating and revoking API tokens, creating, renaming and deleting groups, adding and removing members, and changes to folder grants, model grants, row security, row rules, user attributes and their values. Each entry SHALL say what changed, from and to. A request that changes nothing SHALL record nothing.

#### Scenario: Role change
- **WHEN** an admin changes a user from viewer to editor
- **THEN** an entry names the admin, the user, and the role from viewer to editor

#### Scenario: Grant change
- **WHEN** an admin replaces a folder's grants
- **THEN** an entry lists the groups and levels before and after

#### Scenario: Same grants saved
- **WHEN** an admin saves the grants a folder already has
- **THEN** no entry is recorded

#### Scenario: API token
- **WHEN** a user creates an API token, changes a group with it and an admin revokes it
- **THEN** entries record the creation with its scopes, the change by the user with that token named, and the revocation by the admin, and none holds the token

#### Scenario: Group deleted
- **WHEN** a group with members, grants and row rules is deleted
- **THEN** one entry records how many of each went with it

#### Scenario: Membership from single sign-on
- **WHEN** a single sign-on sign-in, or a start-up reconciliation, adds or removes a group membership
- **THEN** an entry records the change with the system as actor

#### Scenario: Rules moved by a model save
- **WHEN** saving a model rebinds row rules to other columns or drops open tables
- **THEN** Access entries record each rule's group and columns before and after, and the open tables before and after

#### Scenario: Many grants
- **WHEN** one of a folder's 60 grants is changed
- **THEN** the entry shows that grant before and after

#### Scenario: Overlap acknowledged
- **WHEN** an admin's save acknowledges that another model reads the same tables, even if nothing else changed
- **THEN** an entry names the other model

#### Scenario: Attribute value set
- **WHEN** an admin changes a user's values of an attribute
- **THEN** an entry names the user, the attribute and up to 20 values before and after, with their number

#### Scenario: Attribute values from single sign-on
- **WHEN** a single sign-on sign-in changes a user's values
- **THEN** an entry records the change with the system as actor, and a sign-in that changes none records none

#### Scenario: Mapping changed
- **WHEN** an admin changes an attribute's claim
- **THEN** an entry records the claim before and after and how many users' values were removed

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

### Requirement: Recorded exports
The system SHALL record every report and run export it produces, with its format and the block if it is of one block. An export SHALL NOT be returned unless its entry is recorded.

#### Scenario: Report exported
- **WHEN** a viewer exports a report as XLSX
- **THEN** an entry names the viewer, the report, the format and the file size

#### Scenario: Export refused
- **WHEN** an export fails or is refused
- **THEN** no entry is recorded

### Requirement: Recorded deliveries
The system SHALL record manual sends, retries and destination tests by the person who asked, and the final delivered or failed state of every delivery by its sender or, for a scheduled one, the system. The entry SHALL hold the report, the schedule, the destination and the recipient or channel, and for a failure the reason shown in the run.

#### Scenario: Scheduled delivery
- **WHEN** a scheduled delivery is sent
- **THEN** one entry with the system as actor records the report, schedule, destination and target

#### Scenario: Manual retry
- **WHEN** an editor retries a failed delivery and it is then sent
- **THEN** one entry records the retry by that editor and another the delivery

#### Scenario: Entry can't be written after sending
- **WHEN** a message was sent and its entry can't be stored
- **THEN** the delivery is still recorded as delivered, is not sent again, and the problem is logged

#### Scenario: Report deleted while sending
- **WHEN** a report is deleted while one of its messages is being sent, and the message is sent
- **THEN** an entry records the delivery

#### Scenario: Delivery fails for good
- **WHEN** a delivery has failed its last attempt
- **THEN** one failed entry records the reason

#### Scenario: Attempt to be retried
- **WHEN** an attempt fails and another is scheduled, or a delivery is cancelled before being sent
- **THEN** no entry is recorded

### Requirement: Entries match changes
An entry SHALL be committed if and only if the stored change it describes is. Final delivery states, messages already sent and refused sign-ins SHALL stand even if their entry can't be stored. A request refused for permission, validation or conflict SHALL record nothing, apart from refused sign-ins and wrong share link passwords.

#### Scenario: Change rolled back
- **WHEN** a change fails after its entry was written
- **THEN** neither the change nor the entry exists

#### Scenario: Entry can't be written
- **WHEN** an entry can't be stored
- **THEN** the change it describes is not made and the request fails

#### Scenario: Upload can't be recorded
- **WHEN** the entry of a source upload can't be stored
- **THEN** no source is registered and no uploaded file is left behind

### Requirement: Entry content
An entry SHALL hold its time, actor, action, result, the affected item's type, id and name, the client IP for requests, the API token used if any, and action details. Actor and item names SHALL be kept as they were at the time, except that a deleted user's name and email are replaced. Entries SHALL NOT hold passwords, tokens, secrets, report or model definitions, query results or prompt answers, and SHALL be bounded in size.

#### Scenario: User renamed or removed
- **WHEN** a user is renamed, or an item other than a user no longer exists
- **THEN** its entries still show the names it had

#### Scenario: User deleted
- **WHEN** a user is deleted
- **THEN** their entries show "Deleted user" in place of their name and email

#### Scenario: Destination secret changed
- **WHEN** an admin replaces a destination's password
- **THEN** the entry says the settings changed and holds no secret

#### Scenario: Large rule
- **WHEN** a row rule with 1000 values is saved
- **THEN** the entry holds the first 20 values of each condition and the number of values

### Requirement: Admin only
Only admins SHALL read or export entries or read or change retention, and only from a signed-in session, not with an API token. The API SHALL offer no way to change or delete single entries.

#### Scenario: Editor asks
- **WHEN** an editor requests the list, an export or retention
- **THEN** the response is 403

#### Scenario: Signed out
- **WHEN** a request without a session asks for the audit log
- **THEN** the response is 401

#### Scenario: Cross-origin export
- **WHEN** an export or retention change comes from another origin
- **THEN** it is refused and records nothing

### Requirement: Filtering
The audit log SHALL be a live list, newest first, in pages, filtered by kind, action, result, person, a start and end time, and text matched without regard to case in the actor's name and email and the item's name. Filters SHALL combine, and text SHALL be matched literally.

#### Scenario: Combined filters
- **WHEN** an admin filters by kind Access and a person
- **THEN** only that person's access changes are listed

#### Scenario: Next page
- **WHEN** an admin loads the next page while new entries arrive
- **THEN** it continues after the last listed entry, repeating none, even when entries share a time

#### Scenario: Bad cursor
- **WHEN** a page is requested with a malformed cursor
- **THEN** the response is 400

#### Scenario: Wildcard characters
- **WHEN** an admin searches for `100%`
- **THEN** only entries containing that text match

#### Scenario: Search a refused email
- **WHEN** an admin searches for an email whose sign-ins were refused
- **THEN** those refusals are listed

### Requirement: Audit log page
Admins SHALL have a File › Audit log page with the filters except the search text kept in its address, the list, the selected entry's details, loading of further pages, an export button and the retention setting.

#### Scenario: Review a change
- **WHEN** an admin selects a role change
- **THEN** the preview shows who, when, from which IP, which user, and the role before and after

#### Scenario: Date filter
- **WHEN** an admin picks a start and end date
- **THEN** entries from the start of the first day to the end of the last, in the browser's time zone, are listed, including days that are 23 or 25 hours long

#### Scenario: Nothing matches
- **WHEN** no entry matches the filters
- **THEN** the page says so

### Requirement: Exporting entries
Admins SHALL export the filtered entries as CSV, protected against formula injection like other exports. An export over 50,000 entries or the export size limit SHALL be refused with 413 and an explanation, never cut short, and SHALL wait for an export slot like other exports. The export SHALL be recorded with its filters and entry count.

#### Scenario: Filtered export
- **WHEN** an admin exports while filtering by Exports
- **THEN** the CSV holds exactly the matching entries, newest first, and a new entry records the export

#### Scenario: Too many entries
- **WHEN** more than 50,000 entries match
- **THEN** the response is 413 asking to narrow the filters

#### Scenario: Export can't be recorded
- **WHEN** the export's own entry can't be stored
- **THEN** no file is returned

#### Scenario: Formula in a name
- **WHEN** an entry's item name starts with `=`
- **THEN** the CSV field is guarded with a leading apostrophe

### Requirement: Retention
Admins SHALL set how many days entries are kept, from 30 to 3650, or forever. The initial value SHALL be 365 days. Older entries SHALL be removed at least hourly. Changing the value SHALL be recorded, and the interface SHALL confirm a change that will remove entries sooner.

#### Scenario: Old entries removed
- **WHEN** the clean-up runs with retention at 90 days
- **THEN** entries older than 90 days are removed and newer ones stay

#### Scenario: Keep forever
- **WHEN** retention is forever
- **THEN** the clean-up removes nothing

#### Scenario: Too short
- **WHEN** an admin sets 7 days
- **THEN** the response is 400 and the setting is unchanged

#### Scenario: Someone else changed it
- **WHEN** an admin saves retention after another admin changed it
- **THEN** the response is 409, the setting is unchanged and the page shows the current value

#### Scenario: Extended while the clean-up runs
- **WHEN** retention is extended
- **THEN** no clean-up that deletes by the earlier value runs after the change is saved

#### Scenario: Unchanged
- **WHEN** the current value is saved again
- **THEN** no entry is recorded

#### Scenario: Shorten
- **WHEN** an admin chooses a shorter retention on the page
- **THEN** a confirmation says older entries will be deleted for good before it is saved

### Requirement: Recorded password resets by email
The system SHALL record each handled reset request, with no actor, the account as affected item when there is one, the email entered, the requester's IP address and, when no email was sent, the reason; each reset by link, with the account as actor and affected item and how many API tokens it revoked; and each change of the account email destination, as an update of each destination that gained or lost it. Requests answered with 429 and refused links SHALL NOT be recorded. No entry SHALL hold a link, token or mail server reply.

#### Scenario: Request
- **WHEN** a reset link is sent
- **THEN** an entry records the account, the IP address and the time

#### Scenario: Unknown email
- **WHEN** a reset is requested for an email with no account
- **THEN** a failed entry records the email entered and the reason

#### Scenario: Mail fails
- **WHEN** sending fails for good
- **THEN** one failed entry records the failure category

#### Scenario: Reset
- **WHEN** a user resets their password by link
- **THEN** an entry names the account, and none holds the token

#### Scenario: Destination chosen
- **WHEN** an admin chooses another destination for account email
- **THEN** an entry for each of the two destinations records the choice before and after, and choosing the one already chosen records nothing

### Requirement: Recorded share links
The system SHALL record creating and revoking share links, changing the share link setting, each view returned, and wrong passwords for working links. No entry SHALL hold a secret or password. A view SHALL NOT be returned unless its entry is recorded. Views SHALL be recorded as anonymous with the address, the link and the report. Attempts answered with 404 or 429 SHALL NOT be recorded.

#### Scenario: Link created
- **WHEN** an editor creates a link
- **THEN** an entry names the editor, the report, the link, its group, its expiry and whether it has a password

#### Scenario: Link viewed
- **WHEN** someone opens a link
- **THEN** an entry with no actor holds the report, the link and the client address

#### Scenario: Wrong password
- **WHEN** a wrong password is sent for a working link
- **THEN** a failed view entry is recorded

#### Scenario: Setting saved unchanged
- **WHEN** an admin saves the setting with its present value
- **THEN** nothing is recorded

### Requirement: Recorded user deletion
The system SHALL record deleting a user, with the user's id, whether their content was transferred or deleted, the recipient, and how many reports, folders and schedules were affected. Each report and schedule deleted, each folder and report moved and each schedule given a new owner SHALL also get its own entry, as for the same change made by hand.

#### Scenario: Deletion recorded
- **WHEN** an admin deletes a user and transfers their content
- **THEN** an entry names the admin, the deleted user's id, the recipient and the counts moved, and each re-owned schedule has an entry recording its owner change

#### Scenario: Content deleted
- **WHEN** an admin deletes a user and their two private reports
- **THEN** each report has its own deletion entry besides the user deletion entry

### Requirement: Deleted users in the log
Deleting a user SHALL replace that user's name and email with "Deleted user" in every existing entry, as actor, as target or in details, including refused sign-ins that recorded their email. Entries SHALL keep the user's id, so a deleted user's entries can still be filtered together.

#### Scenario: Pseudonymised
- **WHEN** a user who signed in, created an API token, was added to a group and failed a sign-in is deleted
- **THEN** no entry holds their name or email, and those entries remain with "Deleted user" and their id

### Requirement: Recorded embedding
The system SHALL record creating, changing, rotating and deleting embedding apps, and each embedded view returned. No entry SHALL hold a secret or token. A view SHALL NOT be returned unless its entry is recorded. Views SHALL be recorded with no actor, holding the app, the report, the group, the token's external user id, the names of the attributes it set (not their values) and the client address. Views answered with 401, 404 or 503 SHALL NOT be recorded.

#### Scenario: App created
- **WHEN** an admin creates an app
- **THEN** an entry names the admin, the app, its origins and its groups, without its secret

#### Scenario: Embedded view
- **WHEN** a host shows a report through a token whose `sub` is "user-42"
- **THEN** an entry with no actor holds the app, the report, the group, "user-42" and the client address

#### Scenario: Secret rotated
- **WHEN** an admin rotates an app's secret
- **THEN** an entry names the admin and the app

### Requirement: Recorded query cancellations
The system SHALL record each query an admin cancels, naming the admin, the query, its model, its report if any, its origin and how long it had been waiting or running. The entry SHALL be committed together with the cancel request. A refused cancel (unknown or already ended query) and a repeated cancel of the same query SHALL NOT be recorded.

#### Scenario: Admin cancels a query
- **WHEN** an admin cancels a query of Sales overview
- **THEN** an entry names the admin, the query, its model, Sales overview and how long it had run

#### Scenario: Query without a report
- **WHEN** an admin cancels an API token's query that names no report
- **THEN** the entry names the model and no report

#### Scenario: Waiting query
- **WHEN** an admin cancels a query still waiting for a slot
- **THEN** the entry says how long it had waited

#### Scenario: Refused or repeated cancel
- **WHEN** an admin's cancel is answered 404 or 409 `query_finished`, or repeats a cancel already requested
- **THEN** no new entry is recorded

### Requirement: Recorded questions
The system SHALL record, under Edits, each question asked with Ask your data once the provider has been called, naming the asker, any API token and the model, with the outcome (`answered`, `unanswerable`, `invalid`, `failed` or `cancelled`) and attempt count. Only `answered` SHALL be a success. Entries SHALL NOT hold the question, plan or answer; questions refused before the provider is called SHALL NOT be recorded.

#### Scenario: Answered question
- **WHEN** an editor asks a question of Sales and gets a report on the second attempt
- **THEN** a successful entry names the editor and Sales with outcome `answered` and 2 attempts, and does not contain the question

#### Scenario: Unanswerable or invalid
- **WHEN** the provider says a question can't be answered, or three plans fail validation
- **THEN** a failed entry records the outcome `unanswerable` or `invalid`

#### Scenario: Provider failure
- **WHEN** the provider times out
- **THEN** a failed entry records the outcome `failed`

#### Scenario: Cancelled
- **WHEN** the asker cancels after the provider was called
- **THEN** a failed entry records the outcome `cancelled`

#### Scenario: Refused before the provider
- **WHEN** a question is refused with 400, 403, 404, 409, 429 or 503
- **THEN** no entry is recorded

### Requirement: Recorded aggregate changes
The system SHALL record defining, changing, deleting and manually refreshing a model's aggregates, naming the admin, the model and the aggregate's label, and for a change the settings that changed (label, table, grain, measures, enabled, auto refresh), without the full definition. A change that alters nothing, and automatic builds, SHALL NOT be recorded.

#### Scenario: Aggregate defined
- **WHEN** an admin defines "Sales by month" on Retail
- **THEN** an entry names the admin, Retail and "Sales by month"

#### Scenario: Aggregate disabled
- **WHEN** an admin disables an aggregate
- **THEN** an entry names it and says enabled changed

#### Scenario: Automatic build
- **WHEN** a stale aggregate is rebuilt automatically
- **THEN** no entry is recorded

### Requirement: Recorded definitions export and import
The system SHALL record every definitions export with the number of models and reports in it, and SHALL NOT return the bundle unless the entry is recorded. An applied import SHALL record each folder, model and report it creates or updates with that item's usual entry marked as imported, a tags change as `report.tags`, and one `definitions.import` entry with its counts. A preview, a refused import, and an import that changes nothing SHALL record nothing.

#### Scenario: Export recorded
- **WHEN** an admin exports two models and three reports
- **THEN** a `definitions.export` entry names the admin and the counts

#### Scenario: Import recorded
- **WHEN** an import creates one report and updates one model
- **THEN** the log has a `report.create` and a `model.update` entry marked imported, and a `definitions.import` entry with the counts

#### Scenario: Preview and no-op not recorded
- **WHEN** an admin previews a bundle, then imports a bundle whose items are all unchanged
- **THEN** no audit entry is added
