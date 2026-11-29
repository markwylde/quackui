# Spec Delta

## MODIFIED Requirements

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
