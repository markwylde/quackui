# Proposal

## Why

Admins can't tell which reports and models people actually use, so stale reports pile up and nobody knows what is safe to tidy away or which models matter. QuackUI already records runs and audit entries, but nothing counts views or says when a report or model was last used.

## What Changes

- QuackUI counts, per report and per UTC day, how often it was **viewed** (opened as a document in the app, through a share link or in an embed) and **run** (manual and scheduled runs that were queued). Per model it counts **queries** it answered with a result (in the app or with an API token).
- It keeps, per report, when it was last viewed and last run, and per model when it was last queried.
- Counts are aggregates only: no user, IP, prompt answer or share link is stored with them. Recording is fire-and-forget: it never fails, delays or undoes the request it counts.
- A new admin-only **File › Usage** page lists reports and models for a chosen window (7, 30, 90 or 365 days) with views, runs, queries and last-used dates, sorts and searches them, and highlights **Unused** reports and models (no use in the window, and older than the window). Opening a row opens the report or model. The window, list and filter are kept in the address.
- Two admin-only, session-only endpoints serve the page: `GET /api/usage/reports` and `GET /api/usage/models`. A view is recorded with `POST /api/reports/:id/views`, which needs a session with view access to the report (404 otherwise, tokens refused), so no one can count views of a report they can't see. The app posts it once per tab, when the tab is first shown.
- Day counts older than 400 days are deleted hourly; last-used dates are kept. The migration fills run counts and last-run dates from the runs still stored, and records when usage recording began so the page can say what its counts cover.

## Capabilities

### New Capabilities
- `usage-statistics`: what counts as a view, a run and a query, what is stored about them and for how long, who can read usage, and the File › Usage page.

### Modified Capabilities
- `app-shell`: Primary navigation lists Usage among the admin-only File pages, at `/admin/usage`.
- `browser-commands`: new admin-only `usage.reports` and `usage.models` commands; `workspace.openFile` refuses the Usage page to non-admins.

## Impact

- `apps/api`: migration `0025_usage.sql`; a usage recorder used by the report view endpoint, share and embed views, `RunService.enqueue` and the query routes; usage routes; an hourly prune job.
- `packages/shared`: usage request and response schemas.
- `apps/web`: File › Usage page and menu entry (admins only); optional column sorting in the File-list grid; the report document posts a view when first shown; usage browser commands.
- No new dependency; no API token scope (session only, like the audit log).
