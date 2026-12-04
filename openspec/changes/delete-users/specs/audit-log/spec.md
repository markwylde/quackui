## ADDED Requirements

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

## MODIFIED Requirements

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
