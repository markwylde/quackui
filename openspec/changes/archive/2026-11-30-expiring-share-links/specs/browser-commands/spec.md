# Spec Delta

## ADDED Requirements

### Requirement: Share link commands
Browser commands SHALL list and revoke a report's share links and, for admins, list all links, and read and set the setting, with the interface's permissions. No command SHALL create a link or return its address.

#### Scenario: Revoke by command
- **WHEN** an editor's agent lists a report's links and revokes one
- **THEN** it sees no address, and the link stops working
