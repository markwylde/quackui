# Tasks

## 1. Contracts

- [x] 1.1 Add `packages/shared/src/ask.ts`: `AskPlanSchema` (incl. filter `ignoreCase`), `AskRequestSchema` (trimmed, 1–1000 chars), `AskResponseSchema`, `AskAvailabilitySchema`, `InterpretationSchema`, error codes; export from the index; unit tests for limits and plan parsing pass with `scripts/test.sh bun test --cwd packages/shared`
- [x] 1.2 Add `report.ask` to `AUDIT_ACTIONS.edit` and to the web `ACTION_LABEL`/`FAILED_LABEL`; the existing exhaustive audit label test passes

## 2. Plan conversion (packages/report)

- [x] 2.1 `askModel(model, columns)` removes hidden and masked fields and calculations over them; `askCatalog(model)` renders tables and fields (id, label, role, kind, table, folder, aggregation); tests show a withheld field and a calculation over it never appear
- [x] 2.2 `planToDefinition(plan, model, reservedLabels)` builds one tab and one block per visual without `addToZone`, `rc:` calculation ids with `calc:<key>` rewritten (incl. inside formulas), dimension filters → report filters, measure filters → block filters; problems for excess fields per visual, limit on KPI, >5 calculations, incomplete block, unknown field and bad formula; colliding calculation labels get " (2)"; tests cover each case and each visual
- [x] 2.3 `describePlan(definition, model)` with `filterText` wording and label-based formulas; tests cover the spec's "Filter in words" and "Calculation shown" scenarios

## 3. API

- [x] 3.1 Config (`QUACKUI_AI_*`): provider enum, model default/required, key xor key file (trimmed, missing/empty error), keyless openai needs base URL, URL and timeout validation; config tests cover each spec scenario
- [x] 3.2 Add `@anthropic-ai/sdk` to `apps/api` with `scripts/bun.sh install` (lockfile updated, frozen install passes); providers in `apps/api/src/ask/provider.ts` (anthropic structured output, refusal/no output → failure; openai-compatible `fetch`, bearer only with a key); tests against a local `Bun.serve` stand-in cover request shape, no auth header without a key, timeout, 401 and non-JSON mapping to `ai_failed` without the key in logs or messages
- [x] 3.3 Ask service: rate limit, readiness via the query service before the provider, attempts loop with sanitized repair messages and fixed compile-failure text, preview of every block spec as the asker, reserved labels from the full model, audit entry per outcome (incl. `cancelled` on abort); integration tests with a fake provider cover repair, never-valid, hidden/masked field guessed (and absent from every provider message), no data values in requests, 409 `model_needs_review`, and audit entries for each outcome and none before the provider
- [x] 3.4 Routes `GET /api/ask` and `POST /api/models/:id/ask` via `handler()` (`idleTimeout: 0` on ask), `TOKEN_ROUTES` entries, `AppDeps.ask` wired in `main.ts`/`app.ts`; integration tests cover viewer 403, ungranted model and malformed id 404, empty/long question 400, 429 with `Retry-After`, 503 when off, `reports:read` token 403 on ask and 200 on `GET /api/ask`
- [x] 3.5 `apps/web/server.ts` long-route timeout for the ask route (from `QUACKUI_AI_TIMEOUT_S`) and Vite proxy timeout; server.ts unit test covers the route
- [x] 3.6 `docker-compose.yml` `x-quackui-env` (and web service timeout), `.env.example` entries, README section on configuring a provider and exactly what is sent; verify every new variable appears in all three

## 4. Web

- [x] 4.1 API client and query key for availability and ask; Ask your data panel on File › New (model, question, Ask, progress with Cancel ignoring late replies, errors keeping the question), focused by `?kind=ask`; component tests cover hidden when unavailable, cancel, error display and ask-again replacing the answer
- [x] 4.2 Answer view: interpretation list and preview with the existing block renderer at the answer's model version; Create report with name (title default), folder and browser time zone, then open in Editing; component tests cover the create request body (incl. `timeZone`), opening the document, and `name_taken`/invalid errors keeping the answer
- [x] 4.3 Home "Ask your data" start card for editors when available, grid fits four cards; tests cover shown for editor, absent when unavailable and for viewers

## 5. End to end

- [x] 5.1 `e2e/ai/provider.ts` OpenAI-compatible stand-in and `compose.e2e.yml` wiring; Playwright test asks a question, sees fields/filters/calculation and preview, exercises the invalid-then-valid repair, creates the report and edits it; screenshots of the answer in light and dark; `scripts/e2e.sh` passes
- [x] 5.2 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` pass

## Workflow follow-up

- Archive the change after merge.
