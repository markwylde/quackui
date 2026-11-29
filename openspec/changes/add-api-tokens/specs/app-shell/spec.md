# Spec Delta

## ADDED Requirements

### Requirement: API tokens panel
File › Account SHALL list the user's API tokens with name, access, expiry and last use, marking expired ones, and SHALL offer creating one, starting at 90 days, and revoking one after confirmation. A new token SHALL be shown once with a copy action and a warning that it cannot be shown again. The browser SHALL NOT store it.

#### Scenario: Create and copy
- **WHEN** a user creates a token
- **THEN** it is shown with Copy until they dismiss it with Done or Close, and never again

#### Scenario: Revoke
- **WHEN** a user confirms revoking a token
- **THEN** it disappears from the list

## MODIFIED Requirements

### Requirement: Account menu
The title bar SHALL show the signed-in user's name and role. Clicking them SHALL open File › Account, which offers change password, API tokens, log out and a theme choice of Light, Dark or System. System, the default, SHALL follow the operating system. The choice SHALL be remembered on the device and applied before the page first paints. Log out SHALL also be in the File menu.

#### Scenario: Log out
- **WHEN** a user chooses Sign out
- **THEN** their session ends and they see the login page

#### Scenario: Change password form
- **WHEN** a user submits the change-password form with a wrong current password
- **THEN** the form shows an inline error and the password is unchanged

#### Scenario: Dark theme
- **WHEN** a user chooses Dark in Account and reloads
- **THEN** every screen, including the sign-in page, the ribbon and the docked panes, uses the dark palette without first flashing light

### Requirement: User administration screen
Admins SHALL have File › Users, which lists users (name, email, role, status, date added; the API records no sign-in time). Selecting a user SHALL show a preview with actions to change role, disable or enable, and reset password, and the user's API tokens with an action to revoke each. Disabling a user who has tokens SHALL ask first. Add user SHALL open a dialog. Server rejections (duplicate email, last admin) SHALL be shown inline, and actions the server would refuse for the last active admin SHALL be shown disabled with the reason.

#### Scenario: Last admin error shown
- **WHEN** the only admin tries to demote themselves in File › Users
- **THEN** the screen shows the server's explanation and the user's role is unchanged

#### Scenario: Add user
- **WHEN** an admin chooses Add user, fills in name, email, role Editor and an initial password, and confirms
- **THEN** the dialog closes and the new user is listed and selected
