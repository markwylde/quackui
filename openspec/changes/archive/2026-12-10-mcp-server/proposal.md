# Proposal

## Why

AI clients (Claude, IDE assistants, agents) speak the Model Context Protocol, not QuackUI's REST API. Without an MCP server each client needs custom glue to list models and reports, run queries and fetch results, and that glue is easy to get wrong on permissions (issue #54). API tokens (#53) now give a scoped, revocable credential to build on.

## What Changes

- A new endpoint, `POST /api/mcp`, speaks MCP over the Streamable HTTP transport in its stateless form: one JSON-RPC request per POST, answered with one JSON response. `GET` and `DELETE` answer 405 (no server-sent stream, no sessions).
- It authenticates with an API token only (`Authorization: Bearer quackui_pat_…`): without one it answers 401 with `WWW-Authenticate: Bearer`, whatever cookie is sent, and a request carrying a foreign `Origin` is refused.
- It offers read-and-run tools:
  - `list_models`, `describe_model` (fields the caller can see, as text an LLM can choose from)
  - `query_model` (a query spec against a model)
  - `list_reports` (with optional search and folder), `get_report`
  - `run_report`, `get_run`, `get_run_results` (optionally one block)
- Every tool acts exactly as the matching REST endpoint with the same token: the owner's current role, groups, grants, row security and column security, and the endpoint's token scope. `tools/list` shows only the tools the token's scopes allow.
- Large results are cut to 500 rows per query, and the response says so; SQL text is not returned. Read tools are marked read-only so clients can auto-approve them.
- README documents connecting an MCP client.

No new database tables; no change to the web app's screens.

## Capabilities

### New Capabilities
- `mcp-server`: the MCP endpoint, its transport, authentication, tools, and how tools enforce the caller's access.

### Modified Capabilities
- `api-tokens`: the MCP endpoint, like reading the current user, needs no scope; its tools need their mirrored endpoint's scope.
- `row-level-security`: MCP tools are a path the row filter applies to.
- `column-security`: MCP tools are a path column access applies to.

## Impact

- New `apps/api/src/mcp/` (protocol handling, tool table, in-process dispatch to existing routes); `handler()` gains a token-only option; `createRoutes` wires the endpoint; `TOKEN_ROUTES` gains `/api/mcp`; the web proxy gives it the long-route timeout.
- `packages/shared`: MCP tool input schemas.
- Tests in `apps/api/test/mcp.test.ts`; README section.
- No new dependency: the protocol subset is small JSON-RPC handled in-house.
