# Tasks

Requires `add-folders-and-permissions`, `add-row-level-security` and `add-oidc-sso` to be implemented.

## 1. Export documents and file writers

- [x] 1.1 Move value formatting from `apps/web` into `packages/report` and verify existing web and report tests pass unchanged
- [x] 1.2 Create `packages/export` with `ExportDocument` builders for table, crosstab (uncapped columns, totals) and chart blocks (design D1 inputs), and verify unit tests cover every chart template, `unavailableChart`, excluded inline data, more than 200 crosstab columns, paging, Max rows, truncation, errors and omitted rows
- [x] 1.3 Choose the XLSX library, confirm on Bun that it streams, writes typed cells and never treats strings as formulas, record the choice in design.md, and verify with a test that reads the workbook back
- [x] 1.4 Write the CSV writer with the formula guard and verify tests cover quoting, every risky leading character including full-width forms and leading spaces, negative numbers, dates, nulls, large negative integers and decimals sent as strings, and non-numeric strings in numeric columns
- [x] 1.5 Write the XLSX writer (information sheet, sheet naming, cell formats, format limits) and verify tests read back types, formats, unique names, notices and `=`-prefixed text

## 2. API export

- [x] 2.1 Add shared export request schemas, `ExportService` and `QUACKUI_EXPORT_*` config, and verify config, queue-full, size-limit and timeout tests
- [x] 2.2 Add `POST /api/reports/:id/export` (drafts, answers, drill, the pinned uncached batch, access checks, `idleTimeout: 0`) and verify integration tests for 403 and 404 cases, row-limited callers, a source or WAL change during export, a model publish during export, an export longer than 10 seconds, prompted and drilled data, an unanswered required prompt, a viewer-submitted draft, partial failure and the row cap
- [x] 2.3 Add `POST /api/runs/:id/export` using `canViewRunData`, and verify integration tests for changed source data, omitted rows, failed blocks, active runs, hidden runs and differing row filters
- [x] 2.4 Give export routes a long timeout in `apps/web/server.ts` and `vite.config.ts`, pass `QUACKUI_EXPORT_TIMEOUT_S` to `api` and `web` in Compose, and verify with a web server test and `docker compose config`
- [x] 2.5 Abort queries and rendering when the client disconnects, and verify a test that the export slot is freed

## 3. PDF renderer

- [x] 3.1 Add `apps/renderer` and `docker/renderer.Dockerfile` with headless Chromium running non-root with its sandbox, and verify in Docker that it prints a page and has no published port or data mounts
- [x] 3.2 Add the render-only page in `apps/web` with the print layout and ready signal, and verify tests for page headers, repeated table headers, wide-crosstab splitting and the PDF row limit
- [x] 3.3 Implement the renderer endpoint (token, fresh context, request blocking, inline assets, limits) and verify tests for a missing token, a blocked external request, an inline asset and a timeout
- [x] 3.5 Create the shared token file in `docker/api-entrypoint.sh` (design D3) and verify `scripts/entrypoint-test.sh` covers owner, group, mode, a data folder owned by an unusual UID, and a renderer that starts before the API
- [x] 3.4 Wire PDF into `ExportService` with `renderer_unavailable` handling, add the Compose service, and verify that a report with a chart and a 600-row table yields a multi-page PDF containing the last row, and that XLSX works with the renderer stopped

## 4. Web interface

- [x] 4.1 Add export actions to the Home ribbon, block context menu and finished run document, with progress, errors and incomplete-data warnings, and verify component tests including unavailable states
- [x] 4.2 Add Print using the print layout and verify component tests that chrome is hidden and all returned rows are present
- [x] 4.3 Add export and print commands to `window.quack` and verify the command coverage test passes
- [x] 4.4 Add a Playwright test that downloads CSV, XLSX and PDF from a report and CSV from a run, and verify it passes with `scripts/e2e.sh`

## 5. Documentation and integration

- [x] 5.1 Document export, print, the renderer and the new settings in README and `.env.example`, and verify the settings match `config.ts` and `docker-compose.yml`
- [x] 5.2 Replace the stale README "Status" paragraph (it says sources, models, the report builder and runs are "next") with an accurate one, and verify no other README text contradicts it
- [x] 5.3 Add `packages/export` and `apps/renderer` to the AGENTS.md layout and the Dockerfile package lists, and verify `scripts/bun.sh run typecheck`, `scripts/bun.sh run lint`, `scripts/test.sh` and `scripts/smoke.sh` pass

## 6. Relative date periods

- [x] 6.1 (from add-relative-date-filters 4.1) Use one instant per live export, add the screen-date notice and period details to XLSX, PDF payload and Print, and use recorded dates for run exports; verify export tests across midnight and for an old run

## 7. Calculated fields

- [x] 7.1 (from add-calculated-fields 5.1) Carry calculation labels and values through live export, run export and the PDF payload, never as spreadsheet formulas; verify CSV, XLSX and PDF tests, including a formula-like label
