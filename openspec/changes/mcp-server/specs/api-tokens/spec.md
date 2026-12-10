# Spec Delta

## MODIFIED Requirements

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
