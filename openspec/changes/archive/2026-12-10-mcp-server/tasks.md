# Tasks

## 1. Shared contracts

- [x] 1.1 Add `packages/shared/src/mcp.ts`: supported protocol versions (newest first), `MCP_MAX_ROWS = 500`, `MCP_MAX_BODY_BYTES = 1 MiB`, JSON-RPC error codes, and zod input schemas for the eight tools (`modelId`, `reportId`, `runId` UUIDs; `query_model.spec` reuses `QuerySpecSchema`; `list_reports` `query`/`folderId`; `run_report` `answers`; `get_run_results` `blockId`); export from the package index

## 2. Endpoint and authentication

- [x] 2.1 `handler()` option `tokenOnly`: no token → 401 + `WWW-Authenticate: Bearer` before origin/session checks; invalid token → 401 + `WWW-Authenticate: Bearer`; valid token with a foreign or `null` `Origin` → 403
- [x] 2.2 `apps/api/src/mcp/protocol.ts`: parse one JSON-RPC message (parse error -32700, batch / non-object / `null` id -32600, both 400); `initialize` (version negotiation, `tools` capability, `serverInfo` name `quackui` + `QUACKUI_VERSION` or `0.0.0`, instructions), `ping`, `tools/list`, `tools/call` (omitted `arguments` → `{}`, missing/unknown name -32602); notifications and client responses → 202; unknown method -32601 (200); ids `0` and `""` echoed
- [x] 2.3 `apps/api/src/mcp/routes.ts`: `POST /api/mcp` (viewer, `tokenOnly`, `idleTimeout: 0`, body read as text with the 1 MiB streaming limit → 413, bad `MCP-Protocol-Version` header → 400 except on `initialize`); `GET`/`DELETE` (viewer, `tokenOnly`) → 405 with `Allow: POST`
- [x] 2.4 Add the three `/api/mcp` routes to `TOKEN_ROUTES` with scope `"any"`; in `createRoutes`, copy the route table (both levels) before `instrumentRoutes` and hand the copy to `mcpRoutes`
- [x] 2.5 Web proxy: treat `POST /api/mcp` as a long route with the query-batch limit (`longRouteTimeout`), with a unit test

## 3. Tools

- [x] 3.1 `apps/api/src/mcp/dispatch.ts`: internal request (Authorization, `x-forwarded-for: ctx.ip`, forwarded host/proto, abort signal, encoded params, JSON body) to a route handler from the copied table with a stub server; 2xx JSON → value; error → `{ code, message, problems? }`
- [x] 3.2 `apps/api/src/mcp/tools.ts`: tool table (name, description, input schema via `z.toJSONSchema(..., { io: "input", unrepresentable: "any" })`, mirrored route key, `readOnlyHint` for all but `run_report`); scope read from `TOKEN_ROUTES`; `tools/list` filtered by `scopeAllows`; invalid arguments → `isError`
- [x] 3.3 `list_models`, `list_reports`, `get_report` via dispatch; `run_report` and `get_run` via dispatch with `sql`/`params` stripped from listed queries
- [x] 3.4 `query_model` and `get_run_results` (optional `blockId`) via dispatch, with result shaping (drop `sql`/`params`, cap 500 rows, `rowsReturned`/`rowsOmitted`, drop folds past the cut)
- [x] 3.5 `describe_model`: dispatch `GET /api/models/:id`, measure kinds via `measureKinds`, render `askCatalog(askModel(definition, masked), …)` as plain text

## 4. Tests (`apps/api/test/mcp.test.ts`, plus `tokens.test.ts` updates)

- [x] 4.1 Protocol: initialize (echo and fallback versions, server info, no session header), ping with id 0, notification and client response 202, GET/DELETE 405 + Allow without Origin, parse error, batch, null id, unknown method (200), unknown/missing tool name, bad version header, body over 1 MiB → 413
- [x] 4.2 Auth (requests built without the harness's automatic Origin): no credentials → 401 + WWW-Authenticate; session cookie only (also pending password change) → 401; revoked and expired token → 401; foreign and `null` Origin → 403; same origin served; `runs:read` token can initialize
- [x] 4.3 Scopes: unscoped lists all tools with read-only hints; `reports:read` lists only report tools; `runs:write` lists the run tools; out-of-scope call → tool error, no query
- [x] 4.4 Every tool's mirrored route exists in `TOKEN_ROUTES`; the refusing-endpoints list is unchanged; tool calls don't add HTTP metrics for the mirrored routes
- [x] 4.5 Access: row security limits `query_model` like REST; ungranted model and hidden report/run → not found; masked column left out of `describe_model` and handled by `query_model` as REST does
- [x] 4.6 Tools: `list_models`/`list_reports`/`get_report` equal REST; describe then query with listed ids; `describe_model` on a model whose source isn't ready; invalid arguments → `isError`; invalid query → code + problems; omitted arguments; 500-row cap with counts and no SQL
- [x] 4.7 Run flow: `run_report` (with answers) → `get_run` until done → `get_run_results` (all and one block); requester is the token owner; no SQL in run output; missing required prompt → tool error; withheld data matches REST

## 5. Docs and checks

- [x] 5.1 README: "MCP server" section — endpoint, token header, tools and their scopes, example client configuration
- [x] 5.2 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` pass
