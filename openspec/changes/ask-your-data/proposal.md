# Proposal

## Why

New users face an empty canvas and a field list, and must know the model before they can answer anything (#65). Letting them type a question and get back a working, editable report shortens the path from "I want to know X" to a first report, and teaches the model's fields by showing which ones answered it.

## What Changes

- **Ask your data** on File › New (and a start card on Home): an editor picks a model they can use, types a question in plain language and asks.
- The server sends the question and a description of the model's fields the asker may see to a configured AI provider, and gets back a structured plan: a visual (table, chart, crosstab or KPI), fields, filters, sort, limit and any report calculations.
- The plan is turned into an ordinary one-block report definition and validated exactly as a saved report is (fields, filters, formulas, chart roles), then compiled for the asker (row and column security included). An invalid plan is sent back to the provider with the problems (revealing nothing it wasn't shown), at most twice; if it still fails, or the provider says the question can't be answered from the model, the asker is told why.
- The answer shows what was chosen: the visual, each field, each filter in words, each calculation with its formula, and the provider's one-line explanation, next to a live preview of the result.
- **Create report** saves the answer through the normal report-create path, in a folder the asker picks, and opens it in Editing, where everything is ordinary and editable.
- Only metadata leaves QuackUI: the question, the model's name and description, its tables' labels and descriptions, and visible fields' ids, labels, roles, kinds, tables, folders and measure aggregations. Fields hidden or masked from the asker, other models, data values, SQL and identity are never sent.
- A configurable AI provider through environment variables: `QUACKUI_AI_PROVIDER` (`anthropic` or `openai` for any OpenAI-compatible endpoint), `QUACKUI_AI_MODEL` (defaults to `claude-opus-5-5` for Anthropic), `QUACKUI_AI_API_KEY` / `QUACKUI_AI_API_KEY_FILE`, `QUACKUI_AI_BASE_URL`, `QUACKUI_AI_TIMEOUT_S`. Unset provider: the feature is off and hidden.
- Asking is rate limited per user, the ask route is exempt from the 10-second idle timeouts, and every question sent to the provider is recorded in the audit log (model, outcome, attempts; not the question text or the answer).

Out of scope: multi-turn conversation or follow-up questions, answering across several models, sending sample values to the provider, adding blocks to an existing report by question, asking from viewers, share links or embeds, per-model or admin-UI provider settings, streaming answers.

## Capabilities

### New Capabilities

- `ask-your-data`: asking a question of a model, the provider contract and what it may see, validating and repairing the plan, showing the interpretation and preview, creating the report, provider configuration, limits and auditing.

### Modified Capabilities

- `app-shell`: Home's start actions include Ask your data when it is available.
- `audit-log`: questions asked are recorded.

## Impact

- `packages/shared`: ask request/response and plan schemas, availability response.
- `packages/report`: pure plan → report definition, interpretation text, catalog description for the provider.
- `apps/api`: token scope table, AppDeps wiring, AI provider clients (Anthropic Messages through the official `@anthropic-ai/sdk` with structured outputs; OpenAI-compatible chat completions over `fetch`), config, `/api/ask` and `/api/models/:id/ask` routes, rate limit, audit entry.
- `apps/web`: Ask panel on File › New, Home start card, interpretation and preview, audit labels, long-route timeout in `server.ts` and the Vite proxy.
- `e2e`: a stand-in OpenAI-compatible provider in `compose.e2e.yml`.
- `docker-compose.yml`, `.env.example` and a README section. No migration. New dependency: `@anthropic-ai/sdk` in `apps/api`.
