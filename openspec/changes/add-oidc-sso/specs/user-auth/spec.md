# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Authenticated API
All API endpoints except `GET /api/health`, `POST /api/auth/login`, `GET /api/auth/me`, `GET /api/auth/options`, `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback` SHALL require a valid session and return 401 otherwise. `GET /api/auth/me` SHALL return the current user or 401. Linking single sign-on to an account SHALL require a session and be CSRF-protected. `GET /api/auth/options` SHALL return only the offered sign-in methods and the SSO button label.

#### Scenario: Anonymous request
- **WHEN** a request without a session calls a protected endpoint
- **THEN** the response is 401
