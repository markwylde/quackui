# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
