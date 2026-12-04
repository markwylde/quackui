## ADDED Requirements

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
