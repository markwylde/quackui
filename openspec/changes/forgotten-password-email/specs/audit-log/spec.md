## ADDED Requirements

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
