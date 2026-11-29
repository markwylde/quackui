# user-auth Specification

## Purpose
Provides local user accounts, roles and sessions so that QuackUI content can be owned, shared and protected within a team without an external identity provider.

## Requirements

### Requirement: Bootstrap admin
On startup, when no user exists, the system SHALL create an admin user from `QUACKUI_ADMIN_EMAIL` and `QUACKUI_ADMIN_PASSWORD` (defaults `admin@quackui.local` / `quackui-admin`). It SHALL never modify users once any user exists.

#### Scenario: First boot creates admin
- **WHEN** the API starts with no users in the database
- **THEN** an active user with role `admin` exists with the configured email and password

#### Scenario: Existing users untouched
- **WHEN** the API restarts with a different `QUACKUI_ADMIN_PASSWORD` and users already exist
- **THEN** no user is created or changed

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

### Requirement: Login rate limiting
The system SHALL limit failed login attempts per normalised (lower-cased, trimmed) email and per client IP, rejecting further attempts with HTTP 429 until the window passes. An attempt answered with 429 SHALL NOT count towards either limit. The client IP SHALL be taken from the forwarding header set by QuackUI's own web proxy, never from a client-supplied value, except as reported by a configured trusted proxy.

#### Scenario: Repeated failures for one email
- **WHEN** 10 failed logins for the same email occur within 15 minutes
- **THEN** further attempts for that email return 429 until the window passes

#### Scenario: Repeated failures from one IP
- **WHEN** 50 failed logins from the same client IP occur within 15 minutes across different emails
- **THEN** further attempts from that IP return 429 until the window passes

#### Scenario: Retrying while limited
- **GIVEN** an email has reached its limit
- **WHEN** attempts for it continue to be rejected with 429 until the original failures are more than 15 minutes old
- **THEN** the next login with the right password succeeds, if its client IP is not limited

#### Scenario: Rejected for one limit
- **WHEN** an attempt is rejected because its email or its client IP is limited
- **THEN** it does not count towards the other limit either

#### Scenario: Oldest failure expires
- **WHEN** only the oldest of the failures that limited an email leaves the window
- **THEN** one more attempt is checked before the email is limited again

#### Scenario: Concurrent attempts
- **WHEN** more than 10 wrong passwords for one email are submitted at the same time
- **THEN** at most 10 of them are checked and the rest return 429

#### Scenario: Spoofed forwarding header
- **WHEN** a client sends its own `X-Forwarded-For` header through the web proxy
- **THEN** the rate limiter uses the address the proxy observed, not the client-supplied value

### Requirement: Password storage
Passwords SHALL be stored only as salted, slow hashes (argon2id) and SHALL be at least 8 characters long.

#### Scenario: Short password rejected
- **WHEN** a password shorter than 8 characters is set
- **THEN** the request is rejected with a validation error

#### Scenario: No plaintext at rest
- **WHEN** the users table is inspected
- **THEN** no plaintext or reversibly encrypted password is present

### Requirement: Cookie sessions
Sessions SHALL be server-side records referenced by an `HttpOnly`, `SameSite=Lax` cookie (with `Secure` when the public origin is HTTPS), expiring after 14 days of inactivity; activity SHALL extend both the server-side session and the cookie's lifetime. Logout SHALL delete the session.

#### Scenario: Logout
- **WHEN** a logged-in user logs out
- **THEN** the session is deleted and later requests with that cookie return 401

#### Scenario: Idle expiry
- **WHEN** a session has been unused for more than 14 days
- **THEN** requests with it return 401

#### Scenario: Continuous use
- **WHEN** a user keeps using QuackUI for more than 14 days with gaps shorter than 14 days
- **THEN** the browser keeps its session cookie and the user stays signed in

### Requirement: Authenticated API
All API endpoints except `GET /api/health`, `POST /api/auth/login`, `GET /api/auth/me`, `GET /api/auth/options`, `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback` SHALL require a valid session or, where the endpoint accepts one, a valid API token, and return 401 otherwise. `GET /api/auth/me` SHALL return the current user or 401. Linking single sign-on to an account SHALL require a session and be CSRF-protected. `GET /api/auth/options` SHALL return only the offered sign-in methods and the SSO button label.

#### Scenario: Anonymous request
- **WHEN** a request without a session or API token calls a protected endpoint
- **THEN** the response is 401

#### Scenario: API token
- **WHEN** a request with a valid API token and no session calls an endpoint that accepts tokens
- **THEN** it is authenticated as the token's owner

### Requirement: CSRF protection
State-changing API requests (POST, PUT, PATCH, DELETE) SHALL be rejected with 403 unless their `Origin` header exactly matches (scheme, host and port) the public origin: `QUACKUI_PUBLIC_URL` when set, otherwise the scheme and host the web proxy received. A missing or `null` Origin SHALL be rejected. Requests authenticated by an API token, which browsers do not send by themselves, SHALL be exempt.

#### Scenario: Cross-site POST
- **WHEN** a POST arrives with a session cookie and a foreign `Origin`
- **THEN** the response is 403 and no change is made

#### Scenario: Scheme mismatch
- **WHEN** the public origin is `https://bi.example.com` and a POST arrives with `Origin: http://bi.example.com`
- **THEN** the response is 403

#### Scenario: Missing Origin
- **WHEN** a POST without an API token arrives without an `Origin` header
- **THEN** the response is 403

#### Scenario: Same-origin POST
- **WHEN** a POST arrives with an `Origin` equal to the public origin
- **THEN** the request is processed normally

#### Scenario: API token without Origin
- **WHEN** a POST arrives with a valid API token and no `Origin`
- **THEN** the request is processed normally

#### Scenario: Token on a public endpoint
- **WHEN** a login POST arrives with an API token and no `Origin`
- **THEN** the response is 403

### Requirement: Roles
Each user SHALL have exactly one role: `admin` (manage users and, in later changes, sources and models), `editor` (create and edit content) or `viewer` (read and run shared content). Endpoints SHALL enforce the minimum role they need, returning 403 otherwise.

#### Scenario: Viewer calls admin endpoint
- **WHEN** a viewer calls a user-management endpoint
- **THEN** the response is 403

### Requirement: Admin user management
Admins SHALL be able to list users, create users (email, display name, role, initial password), change a user's role, disable or re-enable a user, and reset a user's password. A password set this way SHALL be one the user must change. Disabling a user or resetting their password SHALL end that user's sessions, including any session created by a login that was in progress when the change committed, and revoke their API tokens.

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

### Requirement: Last admin protection
The system SHALL prevent any action that would leave no active admin, including when several such actions run concurrently.

#### Scenario: Demote last admin
- **WHEN** the only active admin tries to change their own role to editor or disable themselves
- **THEN** the request is rejected with 409

#### Scenario: Concurrent demotion
- **WHEN** the two remaining active admins simultaneously disable each other
- **THEN** exactly one request succeeds and the other is rejected with 409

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

### Requirement: Password sign-in policy
An operator SHALL be able to limit password sign-in to admins; by default every account with a password MAY use it. When limited, a non-admin's password sign-in SHALL fail with the same generic message as a wrong password, after comparable work so timing does not reveal which accounts are admins, non-admin password sessions SHALL end, and the login page SHALL label the password form as admin sign-in.

#### Scenario: Non-admin when limited
- **WHEN** password sign-in is limited and an editor submits a correct password
- **THEN** the response is 401 "Invalid email or password"

#### Scenario: Break-glass admin
- **WHEN** password sign-in is limited and the SSO provider is down
- **THEN** an admin with a password can sign in

#### Scenario: Demoted
- **WHEN** an admin with a password session is demoted while password sign-in is limited
- **THEN** that session ends at its next request

### Requirement: Accounts without a password
An account created by SSO SHALL have no password. Password sign-in to it SHALL fail with the generic message after the same password-checking work as other failures. Its Account page SHALL NOT offer a password change. An admin MAY set a password through password reset. Admins SHALL see in File › Users whether each account has a password and is linked to SSO.

#### Scenario: Password attempt
- **WHEN** someone submits any password for an account without one
- **THEN** the response is 401 with the generic message and the attempt counts towards rate limiting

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
