## ADDED Requirements

### Requirement: Forgotten password request
When password reset email is available, anyone SHALL be able to request a reset link for an email address without signing in. The response, its status and its timing SHALL NOT reveal whether an account exists or is eligible. A link SHALL be sent only to an active account that has a password, may sign in with it under the password policy, and whose address the chosen destination may send to. Reset SHALL be available only while the public URL and secret key are set and an enabled email destination is chosen for account email; otherwise requests SHALL return 404 and the sign-in page SHALL NOT offer it. The link SHALL use the configured public URL, never request headers.

#### Scenario: Eligible account
- **WHEN** a user with a password requests a reset
- **THEN** the response is 204 and an email with a link goes to the account's address

#### Scenario: Unknown email
- **WHEN** a reset is requested for an email with no account
- **THEN** the response is the same 204 and no email is sent

#### Scenario: Ineligible accounts
- **WHEN** a reset is requested for a disabled account, one without a password, or a non-admin while password sign-in is limited to admins
- **THEN** the response is the same 204 and no email is sent

#### Scenario: Not set up
- **WHEN** no destination is chosen, it is disabled, or a required setting is missing
- **THEN** requests return 404 whatever the email, and `GET /api/auth/options` says reset is not offered

#### Scenario: Forged host
- **WHEN** a request arrives with a foreign forwarded host
- **THEN** the emailed link still uses the configured public URL

#### Scenario: Mail settings unusable
- **WHEN** the chosen destination's stored secrets can't be decrypted or its server is down
- **THEN** reset is still offered and the response is the same 204

#### Scenario: Not queued
- **WHEN** the request can't be queued
- **THEN** the response is the same error whatever the email, and it does not count towards the limits

#### Scenario: Cross-site request
- **WHEN** a reset request or a reset arrives without a matching `Origin`, even with an API token
- **THEN** the response is 403

#### Scenario: Temporary mail failure
- **WHEN** the mail server fails temporarily
- **THEN** sending is retried a limited number of times

### Requirement: Forgotten password rate limiting
The system SHALL limit reset requests to 3 per normalised email and 20 per client IP in 15 minutes, rejecting further ones with HTTP 429 until the window passes. A rejected request SHALL NOT count. Unknown emails SHALL count like known ones, and these counts SHALL be separate from failed sign-ins.

#### Scenario: Repeated requests for one email
- **WHEN** a fourth request for one email arrives within 15 minutes
- **THEN** the response is 429, whether or not the account exists, and no email is sent

#### Scenario: Many emails from one IP
- **WHEN** a client IP has requested resets for 20 emails within 15 minutes
- **THEN** its further requests return 429

#### Scenario: Concurrent requests
- **WHEN** more than 3 requests for one email arrive at once
- **THEN** exactly 3 are accepted

#### Scenario: Sign-in unaffected
- **WHEN** an email has reached its reset limit
- **THEN** signing in with its correct password still works

### Requirement: Password reset by link
A reset link SHALL work once, and expire one hour after it is made. Only a hash of its token SHALL be stored, and the token SHALL NOT appear in any URL sent to a server. Opening the link SHALL change nothing. Resetting SHALL set a valid new password that differs from the current one, end all the account's sessions and API tokens, meet a required password change, end every other reset link of the account and clear its failed sign-in count. It SHALL NOT sign the user in. A link SHALL be refused, with one message for every reason, when it is unknown, used, expired, or the account has since been disabled, had its password or role changed, its password reset, or stopped being eligible. A refused new password SHALL leave the link usable.

#### Scenario: Reset
- **WHEN** a user opens a link and chooses a valid new password
- **THEN** the new password works, the old one does not, and earlier sessions and API tokens return 401

#### Scenario: Used twice
- **WHEN** a link is used a second time, or twice at the same time
- **THEN** exactly one succeeds

#### Scenario: Expired
- **WHEN** a link is used more than an hour after it was made
- **THEN** it is refused and the password is unchanged

#### Scenario: Two links
- **WHEN** a user requested two links and uses one, or both at the same time
- **THEN** exactly one succeeds

#### Scenario: Overtaken by an admin
- **WHEN** an admin resets the password or disables the account after a link was sent
- **THEN** the link is refused

#### Scenario: Role changed
- **WHEN** an account's role is changed after its link was sent, even if it is changed back
- **THEN** the link is refused

#### Scenario: No longer eligible
- **WHEN** password sign-in is limited to admins after a non-admin's link was sent
- **THEN** the link is refused

#### Scenario: Same password
- **WHEN** the new password is the current one, or is too short
- **THEN** it is rejected with a validation error and the link still works

#### Scenario: Required change
- **WHEN** an account that must change its password is reset by link
- **THEN** its next password sign-in is not restricted

#### Scenario: Locked out by failures
- **WHEN** an email has reached its failed sign-in limit and its user resets the password
- **THEN** they can sign in at once, if their client IP is not limited

#### Scenario: Session created during the reset
- **WHEN** a login with the old password is being verified while a reset commits
- **THEN** any session that login creates is rejected on its first use

## MODIFIED Requirements

### Requirement: Authenticated API
All API endpoints except `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `GET /api/auth/me`, `GET /api/auth/options`, `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback` SHALL require a valid session or, where the endpoint accepts one, a valid API token, and return 401 otherwise. `GET /api/auth/me` SHALL return the current user or 401. Linking single sign-on to an account SHALL require a session and be CSRF-protected. `GET /api/auth/options` SHALL return only the offered sign-in methods, the SSO button label and whether password reset is offered.

#### Scenario: Anonymous request
- **WHEN** a request without a session or API token calls a protected endpoint
- **THEN** the response is 401

#### Scenario: API token
- **WHEN** a request with a valid API token and no session calls an endpoint that accepts tokens
- **THEN** it is authenticated as the token's owner

### Requirement: Required password change
An account SHALL be required to change its password when that password is the default bootstrap password, or was set by an admin creating the account or resetting its password since this requirement applied, until the account's own password change or a reset by link succeeds. While required, a session created by password sign-in SHALL only be able to read its own user, change its password and sign out, besides endpoints that need no session; every other request SHALL return 403 with code `password_change_required` and have no effect, whatever the role. A bootstrap password other than the default SHALL NOT be required to change. Sessions created by single sign-on SHALL NOT be restricted.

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
