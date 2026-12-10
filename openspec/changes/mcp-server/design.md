# Design

## Context

API tokens (`api-tokens` spec) authenticate through `handler()` in `apps/api/src/http.ts`: a route opens to tokens only when `TOKEN_ROUTES` (`auth/token-scopes.ts`) names its scope, and the handler checks the scope before the route runs. Every data route already applies grants, row security and column security for `ctx.user`. Ask your data already renders a model as LLM-readable text from what the caller can see (`askModel` + `askCatalog` in `@quackui/report`).

## Goals / Non-Goals

**Goals:**
- One MCP endpoint whose tools cannot drift from the REST API's permissions.
- Work with current MCP clients (Claude Code, Claude Desktop, IDEs) using a pasted token.

**Non-Goals:**
- Writing reports or models, schedules, exports, folders, listing or cancelling runs, or admin through MCP (later tools can mirror more routes the same way).
- OAuth discovery/authorization server, SSE streams, resumability, sessions, JSON-RPC batches, resources and prompts.
- Any web UI change.

## Decisions

### D1. Stateless Streamable HTTP, hand-rolled
Serve `POST /api/mcp` returning `application/json` only; `GET`/`DELETE` → 405 `Allow: POST` (the transport allows a server without a stream or sessions). No `Mcp-Session-Id`: every request stands alone, which suits the API and needs no storage. Supported protocol versions, newest first: `2025-06-18`, `2025-03-26`, `2024-11-05`; `initialize` echoes a supported requested version, otherwise answers the newest. The `MCP-Protocol-Version` header is checked after parsing and not for `initialize`, so a newer client can still negotiate. Batches (allowed in `2025-03-26`) are refused with -32600: no current client sends them and `2025-06-18` removed them. Methods: `initialize`, `ping`, `tools/list`, `tools/call`; notifications and client responses → 202. `serverInfo.version` is `QUACKUI_VERSION` from the environment when set, else `0.0.0` (versions live in git tags; nothing in the image knows its own).

*Alternative:* `@modelcontextprotocol/sdk`. Rejected: its transport is built around Node `http` objects and sessions, and it adds a dependency tree for ~150 lines of JSON-RPC; AGENTS.md prefers built-ins.

### D2. `handler()` gains `tokenOnly`
`handler()` runs origin and session checks before the route body, so the route cannot itself answer 401 + `WWW-Authenticate` for a missing token. A new option `tokenOnly: true`:
- no QuackUI token → 401 `unauthorized` with `WWW-Authenticate: Bearer` (no origin or session check, cookie ignored);
- an invalid token → the existing 401, plus `WWW-Authenticate: Bearer`;
- a valid token with an `Origin` header that isn't the public origin (including `null`) → 403;
- otherwise as today (scope check, role check, body).

All three methods of `/api/mcp` use it, with access `viewer`, and are in `TOKEN_ROUTES` with scope `"any"`; so they are not "endpoints that refuse tokens", and the `user-auth` list of unauthenticated endpoints stays true. The body is read with the existing streaming size check (exported `readJsonBody` logic, as text, 1 MiB → 413) and parsed in the MCP module so parse failures become JSON-RPC errors.

### D3. Tools dispatch in-process to the existing routes
Each tool builds an internal `Request` for its REST endpoint — `Authorization` copied, `x-forwarded-for: ctx.ip`, forwarded host/proto copied, the outer request's abort signal, path params URL-encoded, a JSON body where the route takes one — and calls that route's handler directly with a stub server (`requestIP` → null, `timeout` no-op). The route re-authenticates the token, checks its scope from `TOKEN_ROUTES`, applies role, grants, row and column security, records audit/usage/query monitoring, and answers exactly as REST would. A 2xx becomes JSON text; an error body becomes `isError: true` with `{ code, message, problems?, retryAfter? }` (from `details.problems` and the `Retry-After` header). Anything a tool throws outside the route becomes `isError: true` with code `internal`, so the client always gets a JSON-RPC result.

`createRoutes` copies the route table (both levels) before `instrumentRoutes` wraps it in place, and hands the copy to the MCP module, so tool calls are not double-counted in HTTP metrics; the outer `/api/mcp` request is counted once.

| Tool | Mirrors | Scope |
| --- | --- | --- |
| `list_models` | `GET /api/models` | `models:read` |
| `describe_model` | `GET /api/models/:id` (D4) | `models:read` |
| `query_model` | `POST /api/models/:id/query` | `data:read` |
| `list_reports` | `GET /api/reports?q=&folderId=` | `reports:read` |
| `get_report` | `GET /api/reports/:id` | `reports:read` |
| `run_report` | `POST /api/reports/:id/runs` | `runs:write` |
| `get_run` | `GET /api/runs/:id` | `runs:read` |
| `get_run_results` | `GET /api/runs/:id/results` | `runs:read` |

`tools/list` filters with `scopeAllows` on the mirrored route's scope read from `TOKEN_ROUTES` (one source of truth; a test asserts every tool's route is listed there).

*Alternative:* call services directly from each tool. Rejected: it duplicates every access check and the scope table, which is exactly where a permissions bug would hide.

### D4. `describe_model` renders from `GET /api/models/:id`
That route already returns the version definition with hidden fields removed and `columnScope.masked`, for any model the caller can see, ready or not. `describe_model` dispatches it, then renders `askCatalog(askModel(definition, masked), { name, description, kinds })`. Measure kinds come from `measureKinds` for the version the route answered with (its bound sources' stored catalogs, metadata only); a missing catalog just leaves a measure's kind blank. `QueryService.load` is not used: it refuses unready models and may rescan sources.

### D5. Result shaping
`query_model` results and each `get_run_results` result drop `sql` and `params`, keep at most `MCP_MAX_ROWS = 500` rows, and when cut add `rowsReturned`/`rowsOmitted` and drop fold markers pointing past the cut; `rowCount` and `truncated` keep the query's values. `run_report` and `get_run` drop `sql`/`params` from each listed query. `get_run_results` takes an optional `blockId` filter so a client can fetch one block of a large report.

### D6. Input schemas and annotations
Tool inputs are zod schemas in `packages/shared/src/mcp.ts`; `inputSchema` is `z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })` (as browser commands do), so `.default([])` fields aren't marked required. `query_model.spec` reuses `QuerySpecSchema`; `cache` and `reportId` are not exposed. Every tool but `run_report` carries `annotations: { readOnlyHint: true }` so clients can auto-approve reads.

### D7. Timeouts
`query_model` can run up to the query timeout (60 s by default), past Bun's 10 s idle timeout. `POST /api/mcp` sets `idleTimeout: 0` in the API, and the web proxy treats it as a long route with the batch limit (`QUACKUI_QUERY_BATCH_TIMEOUT_S` + margin).

## Risks / Trade-offs

- [The internal request re-resolves the token: one extra indexed lookup per tool call] → negligible next to a query.
- [Clients that require OAuth discovery won't connect with a pasted token] → README shows header-based configuration (Claude Code `--header`, `mcp-remote` for desktop clients).
- [A mirrored route changes shape] → tests compare tool and REST answers for the same token.
- [A large `get_report` definition costs the client context] → acceptable; it is what the client asked for.

## Migration Plan

No migration. Rollback is reverting the change; tokens keep working against REST.
