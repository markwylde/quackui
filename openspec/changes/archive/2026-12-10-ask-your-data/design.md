# Design

## Context

Reports are JSON definitions (`packages/shared/src/reports.ts`) validated by `validateReport` (`packages/report/src/validate.ts`) against a model, and created through `POST /api/reports`, which re-checks the definition against the model as the actor sees it (`checkAgainstModel`). Queries go through `/api/models/:id/query`; the query service (`apps/api/src/query/service.ts`) loads a model for an actor (readiness checks, row and column access) and has `preview` to compile SQL. Settings come from environment (`apps/api/src/config.ts`), surfaced to Docker through `x-quackui-env` in `docker-compose.yml` and documented in `.env.example`. A user's view of a model comes from `rowAccess` + `visibleModel` (hidden removed; masked kept but marked). `Bun.serve` closes idle requests after 10s unless a route opts out (`idleTimeout: 0` on the API handler; `longRouteTimeout` in `apps/web/server.ts`; the Vite proxy in dev). The e2e stack already runs a Bun stand-in OIDC provider (`e2e/oidc/provider.ts`).

See proposal.md for why.

## Goals / Non-Goals

**Goals:**
- The provider produces a small, closed plan; QuackUI alone turns it into a definition, so the provider can never produce anything a user couldn't build by hand.
- One validation path (`validateReport` + `preview` as the asker), and nothing the provider wasn't already shown leaks back through repair messages.
- The provider is swappable behind one interface and fakeable in tests.

**Non-Goals:**
- Prompt quality tuning, evals or caching beyond what keeps responses correct.
- Persisting questions or answers server-side.

## Decisions

### D1. A closed plan, not a definition
The provider returns `AskPlan` (zod, `packages/shared/src/ask.ts`):
`{ answerable, reason?, title, explanation, visual: "table"|"chart"|"crosstab"|"kpi", chart?: "column"|"bar"|"line"|"pie", rows: id[], columns: id[], measures: id[], filters: {field, op, values, ignoreCase?}[], sort: {field, dir}[], limit?, calculations: {key, label, role, formula}[] }`.
Meaning per visual: table → `rows` dimensions then `measures` as columns; chart → `rows[0]` category, `columns[0]` optional series, `measures` values; crosstab → `rows`, `columns`, `measures`; KPI → one measure, nothing else. Calculations use a plan-local `key` referenced as `calc:<key>` (in fields and in other calculations' formulas); QuackUI assigns ids with `newCalculationId(REPORT_CALC_PREFIX /* "rc:" */, label, taken)` and rewrites references. Schema kept to JSON-Schema features both providers' structured outputs accept (no unions beyond scalar filter values, no `.max` reliance; limits checked after parsing).
*Alternative:* ask for a `ReportDefinition` directly. Rejected: large schema, frequent errors, and it would expose settings like drill-through or images.

### D2. Pure conversion in `packages/report/src/ask.ts`
- `askModel(model, columns)` → the model minus hidden **and** masked fields (and calculations depending on them): the only model the provider sees and plans are validated against.
- `askCatalog(model)` renders tables (label, description) and fields (id, label, role, kind, table, folder, measure aggregation) plus model calculations; formula functions and period tokens are listed once.
- `planToDefinition(plan, model, reservedLabels)` builds the block field by field (not with `addToZone`, which overwrites single-slot zones and clears `limit`), and records a problem for every field that doesn't fit the visual (second chart category, KPI with two measures, `columns` on a table, limit on a KPI), for more than 5 calculations, and for an incomplete block (`blockQueries(...).kind !== "ready"`). Table without a plan limit keeps the default limit. Dimension filters → report filters (`f1…`), measure filters → block filters. Calculation labels colliding with `reservedLabels` (all labels of the full model, supplied by the API but never sent) get " (2)", " (3)"… Returns `{ definition, problems }` with `validateReport` problems appended.
- `describePlan(definition, model)` → `Interpretation`, reusing `filterText` for filters (so wording matches the rest of the app) and showing formulas with `[Label]`.
All pure and unit-tested. The server computes the interpretation and returns it; the web only displays it.

### D3. Request flow
1. `handler()` validates the body, role and `reports:write`; `canUseModel` → 404.
2. Rate limit (accept-time, one count per question).
3. `queries.load` (or the service's equivalent) for the asker: readiness errors (409) surface before any provider call; pins the model version and gives measure kinds for `validateReport`.
4. Up to 3 attempts: provider → `AskPlanSchema` parse → `planToDefinition` on `askModel` → compile of every spec in `blockQueries` as the asker (as `preview` does).
5. Repair messages: `validateReport`/conversion problems are re-rendered from code + the plan's own ids/labels from the catalog (never raw messages that might name withheld fields); a `preview` refusal becomes the fixed "These fields can't be queried together". Masked fields never reach `preview` because they fail as `unknown_field` in step 4.
6. Audit `report.ask` (kind `edit`, target `{ type: "model", id, name }`, details `{ outcome, attempts }`, outcome success only for `answered`) via the normal audit helper; client abort → `cancelled` (answered 499 `cancelled`, not logged as an error).

### D4. Providers
`apps/api/src/ask/provider.ts` defines `AskProvider { plan(input: { system, messages }, signal): Promise<unknown> }`.
- **anthropic**: official `@anthropic-ai/sdk`, `client.messages.create` with `output_config.format` set to the JSON schema from the SDK's `zodOutputFormat(AskPlanSchema)`, and the text parsed by our own `parsePlan` (so `stop_reason === "refusal"` is seen before any parsing, and unused optional fields sent as `null` are read as absent), `maxRetries: 0`, `timeout` per attempt, `baseURL` from config. Default model `claude-opus-5-5`. `stop_reason === "refusal"` or no parsed output → `ai_failed`. No forced `tool_choice` (rejected by current models). No server-side fallbacks: the model is operator-chosen and fallbacks are model-specific.
- **openai**: `fetch` to `<base>/chat/completions` (default base `https://api.openai.com/v1`, trailing slash stripped) with `response_format: { type: "json_schema", json_schema: { name: "ask_plan", schema } }`, `Authorization: Bearer` only with a key, `AbortSignal.any([client signal, timeout])`. JSON content parsed then checked with `AskPlanSchema`.
Provider HTTP errors map to fixed messages; the raw body is logged at debug level only, never the key. Created once at startup into `AppDeps.ask` (null when off); tests inject a fake.

### D5. Config
`QUACKUI_AI_PROVIDER` enum; `QUACKUI_AI_MODEL`; `QUACKUI_AI_API_KEY` xor `QUACKUI_AI_API_KEY_FILE` (file read at startup, trimmed, empty is an error); `QUACKUI_AI_BASE_URL` (http/https URL); `QUACKUI_AI_TIMEOUT_S` 5–600, default 60, per attempt. Validation rules from the spec run in `loadConfig`. All passed through `x-quackui-env` and listed in `.env.example`, with a README section on what is sent.

### D6. Routes, timeouts, tokens
- `GET /api/ask` (viewer): `{ available }`; token scope `reports:read`.
- `POST /api/models/:id/ask` (editor, `idleTimeout: 0`, token scope `reports:write`): flow D3; errors 503 `ai_unavailable`, 409 readiness, 422 `ai_unanswerable` / `ai_invalid` (with `problems`), 502 `ai_failed`, 429 with `Retry-After`.
- Both added to `TOKEN_ROUTES` (`apps/api/src/auth/token-scopes.ts`).
- `apps/web/server.ts` `longRouteTimeout` covers `/api/models/:id/ask` for `3 × QUACKUI_AI_TIMEOUT_S` plus margin (web service gets the variable in compose); Vite dev proxy timeout likewise.
- Rate limiter: in-memory sliding window per user id, stale buckets pruned on access; per API instance (single-instance deployment).

### D7. Web
`apps/web/src/file/AskPanel.tsx` first on File › New (route already editor-only; `?kind=ask` focuses the question), shown when `GET /api/ask` says available. Ask uses an `AbortController` (Cancel; late replies ignored). The answer shows the interpretation and a preview rendered by the existing block renderer (`BlockView`/`BlockBody`, Reading mode) with the model fetched at the answer's `modelVersion` (refetch if the cached model differs). Create report sends `definition` with `timeZone: browserTimeZone()` set, name and folder; errors keep the answer. Home gets an "Ask your data" StartCard to `/new?kind=ask`; the start-card grid becomes two columns at `lg` when there are four cards.

### D8. e2e stand-in
`e2e/ai/provider.ts`: a Bun server speaking `/v1/chat/completions`, returning canned plans keyed by phrases in the last user message (including an invalid-then-valid case), added to `compose.e2e.yml` with `QUACKUI_AI_PROVIDER=openai`, `QUACKUI_AI_BASE_URL=http://ai:9100/v1`, `QUACKUI_AI_MODEL=stand-in`.

## Risks / Trade-offs

- [Prompt injection via labels, descriptions or the question] → The output is a closed plan validated against the asker's own view and created with their permissions; it can't reach data or actions they lack.
- [Metadata leaves the server] → Off unless an operator configures it; README states what is sent; OpenAI-compatible mode allows a local model.
- [Plans guess wrong filter values, e.g. "North" vs "N"] → No values are sent by design; the preview shows empty results and the report is editable. Sample values could be a later opt-in.
- [Multi-fact models cause unreachable combinations] → Fields carry their table, and compile failures are repaired with a fixed message.
- [Per-instance rate limit] → Acceptable for the single-instance deployment; documented.
- [Opus-class default cost/latency] → Operator can set any model; per-attempt timeout and rate limit bound it.

## Migration Plan

No database change. Off by default; enabling is setting env vars and restarting. Rollback: unset `QUACKUI_AI_PROVIDER`.
