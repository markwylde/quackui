# api-tokens Specification

## Purpose

Lets scripts call the QuackUI API with a named, expiring, revocable credential that never has more access than its owner.

## Requirements

### Requirement: Create a token
A signed-in user SHALL be able to create an API token with a name of 1 to 100 characters, an expiry of 1 to 365 days and optional scopes. The token SHALL be returned once, in the creation response, and SHALL NOT be retrievable afterwards. A user SHALL hold at most 50 unexpired tokens, and SHALL NOT create one while their session must change its password.

#### Scenario: Shown once
- **WHEN** a user creates a token and later lists their tokens
- **THEN** only the creation response contains the token, and the list shows its name, scopes, creation, expiry and last use

#### Scenario: Expiry out of range
- **WHEN** a token is requested with no expiry, 0 days or 366 days
- **THEN** the request is rejected with 400

#### Scenario: Scopes invalid
- **WHEN** a token is requested with an unknown scope or an empty scope list
- **THEN** the request is rejected with 400

#### Scenario: Too many
- **WHEN** a user with 50 unexpired tokens creates another, including concurrently
- **THEN** it is rejected with 409

#### Scenario: Default password
- **WHEN** the bootstrap admin creates a token while still on the default password
- **THEN** it is rejected with 403

### Requirement: Token storage
Only a hash of each token SHALL be stored. Tokens SHALL carry at least 256 bits of randomness and a recognisable `quackui_pat_` prefix, and SHALL NOT be logged.

#### Scenario: No plaintext at rest
- **WHEN** the database is inspected after a token is created
- **THEN** neither the token nor any part of its secret is present

### Requirement: Token authentication
A request with `Authorization: Bearer` and a token SHALL be authenticated by that token alone, and any cookie SHALL be ignored. An unknown, expired or revoked token, or one whose owner is disabled, SHALL get the same 401. An `Authorization` header that does not hold a QuackUI token SHALL be ignored.

#### Scenario: Valid token
- **WHEN** a script sends a valid token and no cookie or `Origin`
- **THEN** the request is processed as the owner

#### Scenario: Bad token with a good cookie
- **WHEN** a request carries an unknown token and a live session cookie
- **THEN** the response is 401

#### Scenario: Proxy's own header
- **WHEN** a reverse proxy adds another bearer or basic `Authorization` header to a browser request
- **THEN** the session cookie authenticates it as before

#### Scenario: Malformed token
- **WHEN** the header starts with the token prefix but is not a known token, with a live session cookie
- **THEN** the response is 401 on endpoints that need authentication, whether or not they accept tokens

#### Scenario: Public endpoint
- **WHEN** a public endpoint is called with a token, valid or not
- **THEN** the token has no effect

#### Scenario: Expired
- **WHEN** a token is used after its expiry
- **THEN** the response is 401

### Requirement: Owner's current access
A token request SHALL have the owner's role, groups, grants and row security as they are at that request.

#### Scenario: Demoted owner
- **WHEN** an admin's token is used after they are made a viewer
- **THEN** admin endpoints answer 403

#### Scenario: Grant removed
- **WHEN** the owner's group loses its grant on a model
- **THEN** the token's next query of that model answers 404

### Requirement: Scopes
A token with scopes SHALL be accepted only by endpoints whose scope it holds, and otherwise get 403. A scope SHALL only narrow access. A write scope SHALL include the read scope of the same area and no other. Reading the current user and the MCP endpoint SHALL need no scope; each MCP tool needs the scope of the endpoint it mirrors. A token without scopes SHALL be accepted by every endpoint that accepts tokens.

#### Scenario: Read-only token
- **WHEN** an editor's token with only `reports:read` lists and then creates a report
- **THEN** the list succeeds and the creation answers 403

#### Scenario: Write includes read
- **WHEN** a token with only `runs:write` starts, reads and cancels a run
- **THEN** all succeed, and listing models answers 403

#### Scenario: Destination settings
- **WHEN** an admin's token with only `runs:read` lists destinations
- **THEN** it receives what an editor would, without their settings

#### Scenario: Row security decisions in a model save
- **WHEN** a token with `models:write` but not `admin:write` saves a model confirming row rules or acknowledging an overlap
- **THEN** the response is 403 and nothing changes

#### Scenario: Whoami
- **WHEN** a token with any scope reads the current user
- **THEN** it receives its owner

#### Scenario: Scope beyond the owner
- **WHEN** a viewer's token with `admin:read` lists users
- **THEN** the response is 403

#### Scenario: Postgres connection details
- **WHEN** an admin's token with only `models:read` reads a Postgres source
- **THEN** it receives the source and catalog without connection details, which need `admin:read`

#### Scenario: Managing Postgres sources
- **WHEN** a token with `models:write` but not `admin:write` adds, edits, tests or deletes a Postgres source
- **THEN** the response is 403 and nothing changes

#### Scenario: MCP endpoint
- **WHEN** a token with only `runs:read` connects to `/api/mcp` and calls `query_model`
- **THEN** the connection succeeds and the tool answers that `data:read` is needed

### Requirement: Session-only endpoints
Endpoints that manage tokens, passwords, single sign-on links, sign-out or user accounts SHALL refuse a valid token with 403, whatever its scopes. An endpoint with no declared scope SHALL refuse tokens.

#### Scenario: Token mints a token
- **WHEN** an unscoped admin token calls token creation, user creation or password reset
- **THEN** the response is 403 and nothing changes

### Requirement: Revoke a token
A user SHALL be able to list and revoke their own tokens, and an admin any user's. Revocation SHALL apply from the next request. Other users' tokens SHALL look missing to non-admins.

#### Scenario: Revoked
- **WHEN** a token is revoked and used again
- **THEN** the response is 401

#### Scenario: Someone else's token
- **WHEN** a user revokes a token id that belongs to another user through their own list
- **THEN** the response is 404 and the token still works

### Requirement: Account changes end tokens
Disabling a user, an admin resetting their password or a reset by emailed link SHALL revoke all their tokens, including one whose creation was in progress, even if it is done by an earlier version that has no tokens. Re-enabling SHALL NOT restore them. A user changing their own password SHALL keep them.

#### Scenario: Disabled and re-enabled
- **WHEN** a user is disabled and enabled again
- **THEN** their earlier tokens answer 401

#### Scenario: Own password change
- **WHEN** a user changes their own password
- **THEN** their tokens still work

#### Scenario: Reset during creation
- **WHEN** an admin resets a password while that user's token is being created
- **THEN** the creation fails with 401 or the new token answers 401

#### Scenario: Rolled back and upgraded
- **WHEN** a version without tokens resets a user's password and QuackUI is upgraded again
- **THEN** that user's earlier tokens answer 401

#### Scenario: Reset by link
- **WHEN** a user resets their password by link, also while a token of theirs is being created
- **THEN** their earlier tokens and that one answer 401

### Requirement: Work created with a token
Runs, reports, schedules and deliveries made with a token SHALL belong to its owner and SHALL continue after the token ends, under the rules that apply to the owner.

#### Scenario: Schedule outlives its token
- **WHEN** a token that created a schedule is revoked
- **THEN** the schedule keeps running as its owner until it is changed or the owner loses access
