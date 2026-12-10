# mcp-server Specification

## Purpose

Lets AI clients that speak the Model Context Protocol list models and reports, run queries and reports, and read results, with exactly the access of the API token's owner.

## Requirements

### Requirement: MCP endpoint
QuackUI SHALL serve MCP at `POST /api/mcp` over the Streamable HTTP transport without sessions: each POST carries one JSON-RPC message, and a request is answered with one `application/json` JSON-RPC response. A notification or a response from the client SHALL get 202 with no body. An authenticated `GET` or `DELETE` SHALL get 405 with `Allow: POST`.

#### Scenario: Initialize
- **WHEN** a client sends `initialize` with protocol version `2025-06-18`
- **THEN** the result carries that protocol version, a `tools` capability, `serverInfo` with name `quackui` and a version, and short usage instructions, and the response has no `Mcp-Session-Id` header

#### Scenario: Unsupported version requested
- **WHEN** a client's `initialize` asks for a protocol version QuackUI does not support
- **THEN** the result carries the latest version QuackUI supports

#### Scenario: Notification
- **WHEN** a client sends `notifications/initialized`
- **THEN** the response is 202 with an empty body

#### Scenario: Client response
- **WHEN** a client posts a JSON-RPC response (an `id` with `result` and no `method`)
- **THEN** the response is 202 with an empty body

#### Scenario: No stream
- **WHEN** a client with a valid token sends `GET /api/mcp` or `DELETE /api/mcp` without an `Origin`
- **THEN** the response is 405 with `Allow: POST`

#### Scenario: Ping
- **WHEN** a client sends `ping` with id `0`
- **THEN** the result is an empty object with id `0`

### Requirement: Protocol errors
Malformed JSON SHALL get a JSON-RPC parse error (-32700) and a message that is not a single JSON-RPC 2.0 request, notification or response (a batch array, or a request with a `null` id) an invalid request error (-32600), both with status 400. A valid request with an unknown method SHALL get -32601, and `tools/call` with a missing or unknown tool name -32602, both with status 200 and the request's id.

#### Scenario: Malformed JSON
- **WHEN** a client posts `{"jsonrpc":`
- **THEN** the response is 400 with error code -32700

#### Scenario: Batch
- **WHEN** a client posts a JSON array of requests
- **THEN** the response is 400 with error code -32600

#### Scenario: Unknown method
- **WHEN** a client calls `resources/list`
- **THEN** the response is 200 with a JSON-RPC error with code -32601 and the request's id

#### Scenario: Unknown tool
- **WHEN** a client calls a tool named `drop_tables`, or `tools/call` without a name
- **THEN** the response is a JSON-RPC error with code -32602

### Requirement: Request limits
A request other than `initialize` whose `MCP-Protocol-Version` header names an unsupported version SHALL get 400 with error code -32600; a missing header SHALL be accepted, and `initialize` SHALL negotiate whatever the header says. A body over 1 MiB SHALL get 413.

#### Scenario: Bad version header
- **WHEN** a `ping` carries `MCP-Protocol-Version: 1999-01-01`
- **THEN** the response is 400

#### Scenario: Newer client initializes
- **WHEN** `initialize` carries `MCP-Protocol-Version: 2099-01-01` and asks for that version
- **THEN** it succeeds with the latest version QuackUI supports

#### Scenario: Body too large
- **WHEN** a client posts a body over 1 MiB
- **THEN** the response is 413 and nothing runs

### Requirement: Token-only authentication
Every method of `/api/mcp` SHALL accept only API tokens, under the rules of `api-tokens`; the endpoint needs no scope itself. A request without a token, or with an unknown, expired or revoked token or one whose owner is disabled, SHALL get 401 with `WWW-Authenticate: Bearer`, whatever cookie it carries. Authentication SHALL be decided first; then a request with an `Origin` header other than QuackUI's public origin, including `null`, SHALL get 403.

#### Scenario: No credentials
- **WHEN** a client posts `initialize` with no token, cookie or `Origin`
- **THEN** the response is 401 with `WWW-Authenticate: Bearer`

#### Scenario: Session cookie only
- **WHEN** a signed-in browser session, including one that must change its password, posts `initialize` from QuackUI's origin without a token
- **THEN** the response is 401 with `WWW-Authenticate: Bearer`

#### Scenario: Revoked or expired token
- **WHEN** a revoked or expired token calls `tools/list`
- **THEN** the response is 401 with `WWW-Authenticate: Bearer`

#### Scenario: Foreign origin
- **WHEN** a valid token's request carries `Origin: https://evil.example` or `Origin: null`
- **THEN** the response is 403

#### Scenario: Same origin
- **WHEN** a valid token's request carries QuackUI's public origin
- **THEN** it is served

#### Scenario: Any scope connects
- **WHEN** a token with only `runs:read` sends `initialize`
- **THEN** it succeeds

### Requirement: Tools
QuackUI SHALL offer these tools, each with a JSON Schema for its input: `list_models` (no input), `describe_model` (`modelId`), `query_model` (`modelId`, `spec`), `list_reports` (optional `query`, `folderId`), `get_report` (`reportId`), `run_report` (`reportId`, optional `answers`), `get_run` (`runId`) and `get_run_results` (`runId`, optional `blockId`). Every tool but `run_report` SHALL be marked read-only. Omitted `arguments` SHALL mean an empty object.

#### Scenario: Unscoped token
- **WHEN** a token without scopes calls `tools/list`
- **THEN** all eight tools are listed, and all but `run_report` carry `readOnlyHint: true`

#### Scenario: No arguments
- **WHEN** `list_models` is called without an `arguments` key
- **THEN** it succeeds

### Requirement: Tool scopes
Each tool SHALL need the token scope of the REST endpoint it mirrors: `models:read` for `list_models` and `describe_model`, `data:read` for `query_model`, `reports:read` for `list_reports` and `get_report`, `runs:write` for `run_report`, and `runs:read` for `get_run` and `get_run_results`. `tools/list` SHALL list only the tools the token's scopes allow, a write scope including its read scope.

#### Scenario: Scoped listing
- **WHEN** a token with only `reports:read` calls `tools/list`
- **THEN** only `list_reports` and `get_report` are listed

#### Scenario: Write includes read
- **WHEN** a token with only `runs:write` calls `tools/list`
- **THEN** `run_report`, `get_run` and `get_run_results` are listed

#### Scenario: Calling a tool beyond the scope
- **WHEN** a token with only `reports:read` calls `query_model`
- **THEN** the result is a tool error saying the token needs `data:read`, and no query runs

### Requirement: Owner's access in every tool
Every tool SHALL act as the token's owner with their role, groups, grants, row security and column security at that call, and SHALL answer what the mirrored REST endpoint answers for the same token, including its refusals, apart from the shaping in "Result size". A model, report or run the owner cannot see SHALL look missing.

#### Scenario: Row security
- **WHEN** a user whose row rule limits a model to one region queries it through `query_model`
- **THEN** only that region's rows are returned, the same as `POST /api/models/:id/query`

#### Scenario: Hidden model
- **WHEN** a token calls `describe_model` or `query_model` for a model its owner has no grant on
- **THEN** the result is a tool error saying it was not found

#### Scenario: Hidden report or run
- **WHEN** a token calls `get_report`, `run_report`, `get_run` or `get_run_results` for a report or run its owner cannot view
- **THEN** the result is a tool error saying it was not found

#### Scenario: Masked column
- **WHEN** the owner's column security masks a column
- **THEN** `describe_model` leaves out the fields that use it and anything depending on them, and `query_model` answers as the REST endpoint does (masked values, or a `column_masked` refusal for filters on it)

#### Scenario: Run data withheld
- **WHEN** a token reads `get_run_results` for a run whose data its owner may not read
- **THEN** it receives what `GET /api/runs/:id/results` gives: no results and `dataWithheld: true`

### Requirement: Tool results
A tool that succeeds SHALL return its answer as one text content item: JSON, except `describe_model`, whose answer is the plain-text catalog. A tool that fails, including on invalid arguments or an unexpected server error, SHALL return a result with `isError: true` whose text is JSON holding the error's `code`, `message`, any `problems` and any `retryAfter` seconds, not a JSON-RPC error, so the client can correct itself.

#### Scenario: Invalid arguments
- **WHEN** `query_model` is called without `modelId`
- **THEN** the result has `isError: true` and names the problem

#### Scenario: Invalid query
- **WHEN** `query_model` names a field the model doesn't have
- **THEN** the result has `isError: true` with the REST endpoint's error code and its list of problems

#### Scenario: Reports listed
- **WHEN** `list_reports` is called with `query` "revenue"
- **THEN** the content is the JSON of `GET /api/reports?q=revenue` for the same token

### Requirement: Model description
`describe_model` SHALL return, as text, the model's name, description, tables and every field the caller can use (id, label, role, kind, table, folder and aggregation), leaving out fields hidden or masked from the caller and anything that depends on them. It SHALL work for any model `GET /api/models/:id` serves, whether or not its sources are ready.

#### Scenario: Field ids usable in queries
- **WHEN** a client describes a model and then queries it using a dimension id and a measure id from the description
- **THEN** the query succeeds

#### Scenario: Source not ready
- **WHEN** a model's source is still being scanned
- **THEN** `describe_model` still returns its catalog, and `query_model` answers the REST endpoint's refusal as a tool error

### Requirement: Result size
`query_model` and `get_run_results` SHALL return at most 500 rows per query result; `rowCount` and `truncated` SHALL keep the query's own values, and when rows are left out the result SHALL add `rowsReturned` and `rowsOmitted`. Fold markers for rows left out SHALL be dropped. `query_model`, `run_report`, `get_run` and `get_run_results` SHALL NOT return SQL text or parameters.

#### Scenario: Large result
- **WHEN** `query_model` returns 2,000 rows
- **THEN** the content holds the first 500 rows, `rowsReturned: 500`, `rowsOmitted: 1500`, and no `sql` or `params`

#### Scenario: Run results
- **WHEN** a finished run has a block with 2,000 rows
- **THEN** `get_run_results` gives that block's first 500 rows with the same counts, and `get_run` lists the run's queries without SQL or parameters

### Requirement: Running reports
`run_report` SHALL start a manual run of a report with optional prompt answers and return the run as `POST /api/reports/:id/runs` does. `get_run` SHALL return its status and `get_run_results` its results, optionally for one block.

#### Scenario: Run and fetch
- **WHEN** a client runs a report, polls `get_run` until it succeeds, and calls `get_run_results`
- **THEN** it receives each block query's result, and the run's requester is the token's owner

#### Scenario: Missing prompt answer
- **WHEN** `run_report` is called for a report with a required prompt and no answer
- **THEN** the result is a tool error with the REST endpoint's message

#### Scenario: One block
- **WHEN** `get_run_results` is called with a `blockId`
- **THEN** only that block's results are returned
