# share-links Specification

## Purpose

Lets people who can edit a report show it, read-only and for a limited time, to people who have no account, with explicitly chosen data access.

## Requirements

### Requirement: Share link setting
Share links SHALL be off until an admin first turns them on. While off, creating a link SHALL be refused with 403 `share_links_disabled` and every link SHALL answer as unknown. Turning them on again SHALL make links that still qualify work again. Any signed-in user MAY read the setting; only admins SHALL change it.

#### Scenario: Off by default
- **WHEN** an editor creates a link on an installation whose admin has not turned share links on
- **THEN** the API answers 403 `share_links_disabled`

#### Scenario: Turned off
- **WHEN** an admin turns share links off while a link is in use
- **THEN** its next view answers 404

#### Scenario: Turned on again
- **WHEN** an admin turns share links on again
- **THEN** links that have not expired or been revoked, and whose creator and group still qualify, work again

#### Scenario: Non-admin
- **WHEN** an editor tries to change the setting
- **THEN** the API answers 403

### Requirement: Create a link
A user who can edit a report SHALL be able to create a link to it with a name, an expiry of 1 to 365 days, a group, an optional password and prompt answers. Every link SHALL expire. A report SHALL have at most 50 unexpired links. Creating SHALL need a session; API tokens SHALL be refused. Without edit on a visible report the API SHALL answer 403.

#### Scenario: Create
- **WHEN** an editor creates a link for 7 days
- **THEN** the response holds its secret once, and later responses hold its name, group, creator, expiry, last view and whether it has a password, but not the secret or password

#### Scenario: No expiry
- **WHEN** a request gives no expiry, or one over 365 days
- **THEN** the API answers 400

#### Scenario: View only
- **WHEN** a user with only view on the report creates a link
- **THEN** the API answers 403

#### Scenario: Too many
- **WHEN** a report has 50 unexpired links and another is created
- **THEN** the API answers 409 `share_link_limit`

### Requirement: Link secrets
A link's secret SHALL be random with at least 256 bits and stored only as a hash. Passwords SHALL be stored only as an argon2id hash and follow the password length policy. The address SHALL carry the secret so that browsers do not send it in the page request, and requests SHALL carry it in their body.

#### Scenario: Stored data
- **WHEN** the database is read
- **THEN** neither the address nor the password of any link can be recovered from it

#### Scenario: Server logs
- **WHEN** a link is opened
- **THEN** no request path or query string holds its secret

### Requirement: Explicit data access
Every link SHALL name one group, with no default. Non-admins SHALL choose only Everyone or a group they belong to, admins any group; the group or Everyone SHALL have use of the report's model. A refused choice SHALL get 400 `share_group_not_allowed`, with the same answer for unknown groups.

#### Scenario: No group
- **WHEN** a request names no group
- **THEN** the API answers 400

#### Scenario: Another group
- **WHEN** an editor names a group they are not in, or an unknown one
- **THEN** both requests get 400 `share_group_not_allowed` with the same body

#### Scenario: Group without the model
- **WHEN** neither the chosen group nor Everyone has use of the model
- **THEN** the API answers 400 `share_group_not_allowed`

### Requirement: Rows and columns of a link
A link view SHALL read data as a non-admin who is in the link's group and Everyone and no other group, and has no user attribute values. Row security and column security SHALL apply on that basis from current rules, grants and protections, whoever created the link or opens it.

#### Scenario: Group rows
- **WHEN** row security is on, Everyone has no rule, and an admin creates a link naming "UK Sales", whose rule is Country is "UK"
- **THEN** its views hold only UK rows and say that data is limited

#### Scenario: Everyone also has a rule
- **WHEN** Everyone's rule is Channel is "Online" and the group's is Country is "UK"
- **THEN** views hold rows that are UK or Online

#### Scenario: Attribute rule
- **WHEN** row security is on and the only rules of the group and Everyone use a user attribute
- **THEN** the view holds no rows and says none are available

#### Scenario: Column grant of the group
- **WHEN** a protected column is granted in full to the link's group only
- **THEN** its views show the column, and views of a link naming Everyone do not

#### Scenario: Hidden and masked columns
- **WHEN** a block uses a column hidden from the group, another shows one masked for it and a third filters by it
- **THEN** the first and third say they can't be shown, the second shows masked values, and other blocks show data

#### Scenario: Signed-in viewer
- **WHEN** an admin signed in to QuackUI opens the link
- **THEN** they see the same data as anyone else

#### Scenario: Rule changed
- **WHEN** an admin changes the group's row rule
- **THEN** the next view follows the new rule

### Requirement: Links follow their creator's access
A link SHALL work only while its creator is active, has the editor role or higher, can edit the report, is an admin or a member of the group (Everyone always counts), and the group or Everyone has use of the model. Otherwise it SHALL answer as unknown, and SHALL work again when the condition holds again. Deleting the report, group or creator SHALL delete the link.

#### Scenario: Creator disabled
- **WHEN** the creator's account is disabled
- **THEN** their links answer 404

#### Scenario: Creator leaves the group
- **WHEN** a creator who is not an admin is removed from the link's group
- **THEN** the link answers 404

#### Scenario: Report moved
- **WHEN** the report moves to a folder the creator can't edit
- **THEN** the link answers 404

#### Scenario: Model use removed and restored
- **WHEN** use of the model is taken from the group and later given back
- **THEN** the link answers 404 in between and works afterwards

#### Scenario: Group without folder access
- **WHEN** the group has use of the model but no access to the report's folder
- **THEN** the link works, because its creator can edit the report

#### Scenario: Group deleted
- **WHEN** an admin deletes the link's group
- **THEN** the link is gone and the group's audit entry counts it

### Requirement: View a link
Opening a working link SHALL show the report's name, data time, tabs and blocks with data computed on that view, without signing in. An unknown, expired, revoked or stopped link, and any link while the feature is off, SHALL get one 404 answer with the same body. Responses SHALL NOT be cacheable.

#### Scenario: Open
- **WHEN** someone without an account opens a working link
- **THEN** they see the saved report with current data and no way to edit, query, drill or export

#### Scenario: Expired
- **WHEN** a link is opened after its expiry
- **THEN** the page says the link doesn't work, with the same answer as for an unknown secret

#### Scenario: Report edited
- **WHEN** the report is saved with another block
- **THEN** the next view shows it

#### Scenario: Nothing to show
- **WHEN** every block fails, or the report has only text and images
- **THEN** the view is still returned

### Requirement: Release of a view
Before a computed view is returned, the link SHALL be checked again: if it no longer works the answer SHALL be the 404, and if the rows or columns it may read, or the saved report, have changed the answer SHALL be 503 with `Retry-After` and no data. The check, the audit entry and the last-view time SHALL be one transaction that a revocation waits for or precedes.

#### Scenario: Stopped during a view
- **WHEN** a link is revoked or expires, the feature is turned off, or its creator loses edit while its queries run
- **THEN** the answer is the 404 and no data is returned

#### Scenario: Policy tightened during a view
- **WHEN** a row rule or column grant of the group changes while its queries run
- **THEN** the answer is 503 without data, and the next view follows the change

#### Scenario: Report edited during a view
- **WHEN** an editor saves the report while its queries run
- **THEN** the answer is 503 without data, and the next view shows the saved report

#### Scenario: Entry can't be written
- **WHEN** the audit entry can't be stored
- **THEN** no data is returned

### Requirement: Content of a view
A view SHALL carry only what is needed to draw the report: an explicit list of fields, without SQL, bound parameters, filters, formulas, labels of fields that shown blocks do not use, or error details. A block that fails SHALL say only that it can't be shown. It SHALL state prompt answers only of fields the link has in full, and carry only images the report uses.

#### Scenario: Filters
- **WHEN** a report has a filter that is not a prompt, and a calculation
- **THEN** results respect them and the response holds neither the filter's values nor the formula

#### Scenario: Failing block
- **WHEN** one block's query fails
- **THEN** that block says it can't be shown, the response holds none of its fields, and the others show data

#### Scenario: Image block
- **WHEN** a report with an image block and an unused image is opened by link
- **THEN** the block's image shows and the response does not hold the other

### Requirement: Prompt answers of a link
A link SHALL keep the prompt answers given when it was created, including prompts cleared, and views SHALL use them, with defaults for other prompts. Answers that don't fit the saved report, or a required prompt without answer or default, SHALL be refused with 400 at creation. While the saved report no longer accepts a kept answer, the link SHALL answer as unknown rather than show more than was shared.

#### Scenario: Fixed answer
- **WHEN** a link is created with Year answered 2024 and the default is 2023
- **THEN** its views show 2024, and a relative period answer moves with the date

#### Scenario: Cleared prompt
- **WHEN** a link is created with an optional prompt cleared that has a default
- **THEN** its views are not filtered by the default

#### Scenario: Prompt changed
- **WHEN** an editor changes the field or operator of an answered prompt, such as from is to is not
- **THEN** the link answers 404, and its list entry says the report's prompts changed

#### Scenario: Case setting changed
- **WHEN** an editor makes an answered "contains" prompt ignore case, or match case again
- **THEN** the link answers 404, and its list entry says the report's prompts changed

#### Scenario: Link made before case settings
- **WHEN** a link was created before this change with an answered "contains" prompt that still has no case setting
- **THEN** the link keeps answering, matching case-sensitively

#### Scenario: Prompt removed
- **WHEN** an editor removes an answered prompt and saves
- **THEN** the link answers 404, and its list entry says the report's prompts changed

### Requirement: Link password
A view of a link with a password SHALL need it: without one the API SHALL answer 403 `share_password_required`, with a wrong one 403 `share_password_wrong`, running no query. Password checks at one time SHALL be bounded over all links. Failed attempts SHALL be limited to 10 per link and client address and 100 per link in 15 minutes, then 429. A correct password SHALL not count.

#### Scenario: Password asked
- **WHEN** someone opens a link with a password
- **THEN** the page asks for it and reveals nothing about the report, its name included

#### Scenario: Guessing
- **WHEN** an address sends 10 wrong passwords for a link within 15 minutes
- **THEN** further attempts from it get 429, even with the right password

#### Scenario: Expired link
- **WHEN** an expired link with a password is opened
- **THEN** the answer is the 404 of an unknown link and no password is asked for

### Requirement: View limits
Views SHALL be limited to 60 per link and client address in 15 minutes, then 429. Only a limited number of link views SHALL compute at once, separate from exports, and further ones SHALL wait in a bounded line or get 503 with `Retry-After`. Views SHALL obey the export time limit and the limits on query and report size.

#### Scenario: Reloading
- **WHEN** an address opens a link 60 times in 15 minutes
- **THEN** the next view gets 429 and runs no query

#### Scenario: Busy
- **WHEN** the line for link views is full
- **THEN** a view gets 503, and the slots of exports are untouched

### Requirement: List and revoke
Users who can edit a report SHALL see its links, expired ones for 30 days, and revoke any of them; admins SHALL also see and revoke all links. A revoked link SHALL stop at once and be removed. A group's name SHALL be shown only to admins and its members. Lists SHALL say when a link has stopped working and, to admins and the creator, why.

#### Scenario: Revoke a colleague's link
- **WHEN** an editor of the report revokes a link someone else made
- **THEN** it answers 404 from the next view

#### Scenario: Hidden report
- **WHEN** a user lists or revokes links of a report they can't see
- **THEN** the API answers 404

#### Scenario: View only
- **WHEN** a user with only view lists a report's links
- **THEN** the API answers 403

### Requirement: Share dialog
Reports SHALL offer **Share** in Reading to people who can edit them. The dialog SHALL list links with revoke and create one, requiring a group and saying for each whether its rows or columns are limited or it has no rows. It SHALL say that anyone with the address can see the data, and show the new address once with a copy action.

#### Scenario: Choose a group
- **WHEN** an editor opens the create form
- **THEN** no group is selected, and Create stays disabled until one is

#### Scenario: Turned off
- **WHEN** share links are off and the report has links
- **THEN** the dialog says they are off, lists the links with revoke and offers no create form

#### Scenario: Copy
- **WHEN** a link is created
- **THEN** its address is shown with Copy, and closing the dialog removes it from the page for good

#### Scenario: Applied answers
- **WHEN** an editor has answered prompts and creates a link
- **THEN** the form says those answers are kept with the link

### Requirement: Formats through a link
A shared link's views SHALL show values in the same effective formats as the report, including model default formats.

#### Scenario: Model default through a link
- **WHEN** a report showing Net amount with the model default Currency GBP is viewed through a share link
- **THEN** the link shows `£` values
