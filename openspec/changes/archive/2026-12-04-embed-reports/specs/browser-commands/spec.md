# Spec Delta

## ADDED Requirements

### Requirement: Embedding commands
Browser commands SHALL let admins list embedding apps and change or delete one, with the interface's permissions. No command SHALL create an app, rotate its secret or return a secret.

#### Scenario: Change origins by command
- **WHEN** an admin's agent lists apps and changes one's origins
- **THEN** it sees no secret, and the next embed page load follows the new origins

#### Scenario: Non-admin
- **WHEN** an editor's agent lists embedding apps
- **THEN** the command fails as not authorised
