# Spec Delta

## MODIFIED Requirements

### Requirement: Authenticated API
All API endpoints except `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `GET /api/auth/me`, `GET /api/auth/options`, `GET /api/auth/oidc/start`, `GET /api/auth/oidc/callback`, `POST /api/share/view`, `POST /api/embed/view` and `GET /api/embed/apps/:id/frame` SHALL require a valid session or, where the endpoint accepts one, a valid API token, and return 401 otherwise. `GET /api/auth/me` SHALL return the current user or 401. Linking single sign-on to an account SHALL require a session and be CSRF-protected. `GET /api/auth/options` SHALL return only the offered sign-in methods, the SSO button label and whether password reset is offered.

#### Scenario: Anonymous request
- **WHEN** a request without a session or API token calls a protected endpoint
- **THEN** the response is 401

#### Scenario: API token
- **WHEN** a request with a valid API token and no session calls an endpoint that accepts tokens
- **THEN** it is authenticated as the token's owner

#### Scenario: Share view
- **WHEN** a same-origin request without a session views a share link
- **THEN** it is answered from the link alone, and a session sent with it changes nothing

#### Scenario: Embedded view
- **WHEN** a same-origin request without a session sends an embed token
- **THEN** it is answered from the token alone, and a session sent with it changes nothing

### Requirement: Required password change
An account SHALL be required to change its password when that password is the default bootstrap password, or was set by an admin creating the account or resetting its password since this requirement applied, until the account's own password change or a reset by link succeeds. While required, a session created by password sign-in SHALL only be able to read its own user, change its password and sign out, besides endpoints that need no session; every other request SHALL return 403 with code `password_change_required` and have no effect, whatever the role. A bootstrap password other than the default SHALL NOT be required to change. Sessions created by single sign-on SHALL NOT be restricted.

The web app SHALL show a change-password page instead of any other page except the share page and the embed page, offering sign-out, and SHALL continue to the page first requested once the password is changed. Admins SHALL see in File › Users which accounts must change their password.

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

#### Scenario: Embed page
- **WHEN** someone whose session must change its password opens an embed page
- **THEN** the embedded report shows
