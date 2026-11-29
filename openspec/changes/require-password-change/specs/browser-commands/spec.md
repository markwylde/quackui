## ADDED Requirements

### Requirement: Commands while a password change is required
While the signed-in session must change its password, every command, including those of the workspace, SHALL be unavailable with code `password_change_required`, except inspecting the session and the sign-in methods, changing the password and signing out.

#### Scenario: Command refused
- **WHEN** a script invokes a user-administration or workspace command in a restricted session
- **THEN** it fails with code `password_change_required` and no request is sent

#### Scenario: Change through commands
- **WHEN** a script changes the password in a restricted session
- **THEN** the desktop window opens and the commands its role allows become available

#### Scenario: Sign out through commands
- **WHEN** a script signs out of a restricted session
- **THEN** the session ends and the sign-in page shows
