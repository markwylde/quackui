# Spec Delta

## ADDED Requirements

### Requirement: API token commands
Browser commands SHALL list and revoke the signed-in user's API tokens and, for admins, another user's, with the interface's permissions. No command SHALL create a token or return one.

#### Scenario: Revoke by command
- **WHEN** an agent lists tokens and revokes one
- **THEN** it sees names, access and expiry but no secret, and the token stops working
