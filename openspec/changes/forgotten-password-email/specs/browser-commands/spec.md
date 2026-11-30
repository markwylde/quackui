## ADDED Requirements

### Requirement: Password reset commands
Browser commands SHALL request a reset link, reset a password given a link's token, and, for admins, choose the account email destination, with the interface's permissions. No command SHALL return a link or token.

#### Scenario: Request
- **WHEN** a script requests a reset link for any address
- **THEN** it receives no indication of whether an account exists

#### Scenario: Choose the destination
- **WHEN** an admin's script chooses an email destination for account email
- **THEN** listing destinations shows it chosen
