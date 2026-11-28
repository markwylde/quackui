## MODIFIED Requirements

### Requirement: Primary navigation
After sign-in the app SHALL show navigation to Sources, Models, Reports and Runs for every role, and Admin only for admins. Pages SHALL use the full width of the window beside the navigation, with no fixed content width. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin signs in
- **THEN** the navigation shows Sources, Models, Reports, Runs and Admin

#### Scenario: Viewer navigation
- **WHEN** a viewer signs in
- **THEN** the navigation shows Sources, Models, Reports and Runs but not Admin, and opening `/admin` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens Reports in a 2400px-wide window
- **THEN** the list spans the width beside the navigation rather than a centred column

### Requirement: Account menu
The app SHALL show the signed-in user's name and role with actions to change password and log out, and a theme choice of Light, Dark or System. System, the default, SHALL follow the operating system. The choice SHALL be remembered on the device and applied before the page first paints.

#### Scenario: Log out
- **WHEN** a user chooses Log out
- **THEN** their session ends and they see the login page

#### Scenario: Change password form
- **WHEN** a user submits the change-password form with a wrong current password
- **THEN** the form shows an inline error and the password is unchanged

#### Scenario: Dark theme
- **WHEN** a user chooses Dark in the account menu and reloads
- **THEN** every screen, including the sign-in page, uses the dark palette without first flashing light
