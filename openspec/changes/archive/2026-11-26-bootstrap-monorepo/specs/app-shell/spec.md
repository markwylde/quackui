# Spec Delta

## Purpose

Defines the authenticated web application frame — sign-in flow, navigation and account pages — that every later QuackUI feature plugs into.

## ADDED Requirements

### Requirement: Sign-in gate
The web app SHALL show the login page to anyone without a valid session and SHALL return a signed-in user to the page they originally requested.

#### Scenario: Anonymous visit
- **WHEN** a visitor without a session opens `/reports`
- **THEN** they see the login page, and after logging in they land on `/reports`

#### Scenario: Session expires while using the app
- **WHEN** an API call returns 401 during use
- **THEN** the user is sent to the login page

### Requirement: Primary navigation
After sign-in the app SHALL show navigation to Sources, Models, Reports and Runs for every role, and Admin only for admins. Sections not yet built SHALL show an empty state explaining they are coming.

#### Scenario: Admin navigation
- **WHEN** an admin signs in
- **THEN** the navigation shows Sources, Models, Reports, Runs and Admin

#### Scenario: Viewer navigation
- **WHEN** a viewer signs in
- **THEN** the navigation shows Sources, Models, Reports and Runs but not Admin, and opening `/admin` directly shows a not-authorised message

### Requirement: Account menu
The app SHALL show the signed-in user's name and role with actions to change password and log out.

#### Scenario: Log out
- **WHEN** a user chooses Log out
- **THEN** their session ends and they see the login page

#### Scenario: Change password form
- **WHEN** a user submits the change-password form with a wrong current password
- **THEN** the form shows an inline error and the password is unchanged

### Requirement: User administration screen
Admins SHALL have a Users screen listing users (email, name, role, status) with actions to create a user, change role, disable or enable, and reset password. Server rejections (duplicate email, last admin) SHALL be shown inline.

#### Scenario: Last admin error shown
- **WHEN** the only admin tries to demote themselves in the Users screen
- **THEN** the screen shows the server's explanation and the user's role is unchanged

### Requirement: Sample data status
While sample data is generating or has failed, the app SHALL show its status to signed-in users.

#### Scenario: Generating
- **WHEN** a user signs in while samples are generating
- **THEN** the app shows a non-blocking "Preparing sample data" indicator that disappears once ready
