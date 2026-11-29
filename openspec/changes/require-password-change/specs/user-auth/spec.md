## REMOVED Requirements

### Requirement: Default credential warning
**Reason**: The prompt could be ignored; the change is now enforced.
**Migration**: See Required password change.

## ADDED Requirements

### Requirement: Required password change
An account SHALL be required to change its password when that password is the default bootstrap password, or was set by an admin creating the account or resetting its password since this requirement applied, until the account's own password change succeeds. While required, a session created by password sign-in SHALL only be able to read its own user, change its password and sign out, besides endpoints that need no session; every other request SHALL return 403 with code `password_change_required` and have no effect, whatever the role. A bootstrap password other than the default SHALL NOT be required to change. Sessions created by single sign-on SHALL NOT be restricted.

The web app SHALL show a change-password page instead of any other page, offering sign-out, and SHALL continue to the page first requested once the password is changed. Admins SHALL see in File › Users which accounts must change their password.

#### Scenario: Upgrade
- **WHEN** an install whose admin still has the default password is upgraded
- **THEN** that admin's next request in a password session is restricted, and other accounts are unaffected

#### Scenario: Default bootstrap password
- **WHEN** the bootstrap admin signs in with the default password and calls an admin endpoint
- **THEN** sign-in succeeds, the endpoint returns 403 `password_change_required`, and nothing changes

#### Scenario: Configured bootstrap password
- **WHEN** the bootstrap admin was created with a configured password other than the default
- **THEN** they can use QuackUI without changing it

#### Scenario: New account
- **WHEN** a user signs in with the initial password an admin gave them
- **THEN** they can do nothing but read their own user, change the password or sign out

#### Scenario: Reset account
- **WHEN** an admin resets a password, including their own, and that user signs in with it
- **THEN** they must change it, even if they had changed an earlier one

#### Scenario: Changed
- **WHEN** a restricted session changes its password
- **THEN** the same session can use everything its role allows, and later sign-ins are not restricted

#### Scenario: Failed change
- **WHEN** a restricted session submits a wrong current password or an invalid new one
- **THEN** the request is rejected and the session stays restricted

#### Scenario: Single sign-on session
- **WHEN** an admin sets a password on an account linked to SSO and its user signs in through SSO
- **THEN** the session is not restricted, and a later password sign-in, where the password policy allows one, is

#### Scenario: Requested page
- **WHEN** a signed-out user opens a report URL, signs in with an initial password and changes it
- **THEN** only the change-password page shows until then, and the report opens afterwards

## MODIFIED Requirements

### Requirement: Login with email and password
Users SHALL log in with email (case-insensitive) and password. Failed logins SHALL return a generic error that does not reveal whether the email exists. Disabled users SHALL NOT be able to log in.

#### Scenario: Successful login
- **WHEN** an active user submits correct credentials
- **THEN** a session is created and the user lands in the app shell, or on the change-password page while a password change is required

#### Scenario: Wrong password
- **WHEN** a user submits an incorrect password
- **THEN** the response is 401 with the message "Invalid email or password"

#### Scenario: Disabled user
- **WHEN** a disabled user submits correct credentials
- **THEN** the response is 401 with the same generic message

### Requirement: Admin user management
Admins SHALL be able to list users, create users (email, display name, role, initial password), change a user's role, disable or re-enable a user, and reset a user's password. A password set this way SHALL be one the user must change. Disabling a user or resetting their password SHALL end that user's sessions, including any session created by a login that was in progress when the change committed.

#### Scenario: Create user
- **WHEN** an admin creates a user with a unique email
- **THEN** the user can log in with the given password and must then change it

#### Scenario: Duplicate email
- **WHEN** an admin creates a user with an email that already exists (case-insensitive)
- **THEN** the request is rejected with 409

#### Scenario: Disable ends sessions
- **WHEN** an admin disables a logged-in user
- **THEN** that user's next request returns 401

#### Scenario: Concurrent login and reset
- **WHEN** a login with the old password is being verified while an admin resets that user's password
- **THEN** any session that login creates is rejected on its first use

### Requirement: Self-service password change
Any logged-in user SHALL be able to change their own password by supplying the current one. The new password SHALL differ from the current one. Other sessions of that user SHALL be ended, and a required password change SHALL be met.

#### Scenario: Change password
- **WHEN** a user supplies the correct current password and a valid new one
- **THEN** the new password works, the old one does not, and their other sessions are ended

#### Scenario: Same password
- **WHEN** a user supplies their current password as the new one
- **THEN** the request is rejected with a validation error and nothing changes

#### Scenario: Change racing an admin reset
- **WHEN** a user's password change is in flight while an admin resets that user's password
- **THEN** the admin's password is the one that works afterwards, and the user's change either completed before the reset or fails with 401
