# Tasks

## 1. Contracts and shared logic

- [x] 1.1 Add `packages/shared/src/reports.ts`:
  - `ReportFilter`, the block schemas (table, chart, crosstab), `ReportDefinition` (1–20 blocks, ≤ 20 report filters, limit 1–10,000, widths);
  - request and response schemas: create, update with `revision`, summary, detail, list;
  - export them from `index.ts`, with unit tests.
- [x] 1.2 Create `packages/report`:
  - package.json, tsconfig and test script; dependencies `@quackui/shared`; dev dependencies `@quackui/query`, `@quackui/catalog`, `@quackui/seed`, duckdb and config;
  - add it to `apps/api` and `apps/web`, update `bun.lock`, and copy it in both Dockerfiles.
- [x] 1.3 `validate.ts`:
  - `validateReport(def, model)` with every code from design D2: fields, ids, sorts, chart rules, filter kind/operator/type, prompt operators, crosstab measure filters, and the 40-filter cap;
  - `ReportProblem` with `blockId` and `filterId`;
  - `validateAnswer(filter, values, model)`;
  - `readiness(block)`.
- [x] 1.4 `queries.ts`: `blockQueries(block, report, {answers, drill}, model)`:
  - filter merge order: report filters, prompts, block filters, drill filters;
  - each prompt yields one filter (answer, else default, else none); `cleared` for optional prompts; `waiting` and `incomplete` results;
  - specs for table, chart and crosstab, including the default chart sorts;
  - crosstab total specs without sort or limit;
  - the 50-filter guard.
- [x] 1.5 `drill.ts`: `drillable`, `drillInto` and `applyDrill`:
  - stored hierarchy id and start index;
  - not offered when the next level is already in the block; nulls are not drillable;
  - row values of the same hierarchy's other levels captured as filters;
  - replace the field in every role, including sorts; the breadcrumb pops.
- [x] 1.6 `pivot.ts` and `chart.ts`:
  - `pivot.ts`: crosstab grid with JSON tuple keys, first-appearance row order, sorted column keys with nulls last, a 200-column cap, total lookups, an `incomplete` flag from any truncated result, and missing vs null cells.
  - `chart.ts`: `chartData` with the 100-category and 12-series caps; truncated and incomplete flags; numeric conversion with the original text kept; gaps; and negative pie slices dropped and counted.
- [x] 1.7 Unit tests for 1.3–1.6, plus correctness tests (`blockQueries` → `compile` → run on the small retail sample):
  - crosstab row, column and grand totals for distinct count (which differs from the sum of cells), average and semi-additive stock, matching the engine's coarser queries;
  - Quarter → Month drill with Year in the row;
  - `incomplete` under a tiny `maxRows`.

## 2. API

- [x] 2.1 Migration `0005_reports.sql`: the `reports` table with a model FK `RESTRICT` and a model index.
- [x] 2.2 `apps/api/src/reports/routes.ts` (through `handler()`):
  - list and get (viewer);
  - create, update, delete and duplicate (editor);
  - default definition, `name_taken`, `stale_revision`, and `invalid_report` (validated against the model's current version), with copy naming and retries;
  - the model row locked `FOR SHARE` in report create and update; foreign-key violations mapped;
  - register the routes in `app.ts`.
- [x] 2.3 Model delete: in a transaction, lock the model `FOR UPDATE`, count its reports, and refuse with 409 `model_in_use` and `details.reports`. Map a foreign-key violation to the same error.
- [x] 2.4 Integration tests:
  - roles (viewer 403 on every write; editor and admin allowed), anonymous 401, bad origin 403;
  - CRUD round trip, default definition, `name_taken` ignoring case;
  - `stale_revision` and the next revision after a save;
  - `bad_request` for a malformed definition; `invalid_report` problems for an unknown field, a wrong role, a sort not shown, a bad filter value type, and a report-filter problem carrying `filterId`;
  - concurrent model update and report save (validated against the committed version); concurrent model delete and report create;
  - duplicate naming ("(copy)", "(copy 2)");
  - `model_in_use` leaving the model and reports unchanged; unknown model 404 on create.
- [x] 2.5 Web client: `api.listReports`, `getReport`, `createReport`, `updateReport`, `deleteReport` and `duplicateReport`.

## 3. Rendering

- [x] 3.1 Report components (`apps/web/src/components/report/`):
  - `useBlockResults(block, report, ctx, {debounce, refreshToken})`: queries per spec through TanStack Query, with abort;
  - the refresh bypass set: only refresh-started fetches send `cache: "refresh"`;
  - mapping of errors to in-block messages (invalid field labels, review and not-ready links, timeout and busy retry, too large, generic fallback);
  - "Not set up yet" and waiting-on-prompt states;
  - the "computed … (cached)" footer.
- [x] 3.2 `TableView`: alignment and number formatting, blanks for nulls, a truncation note, and drillable cells (buttons) through a callback.
- [x] 3.3 `CrosstabView`: grouped column headers, repeated outer row values shown once, measure sub-columns, total row and column plus the grand total, the column-cap note, and drillable row headers.
- [x] 3.4 SVG charts (`charts/`):
  - shared nice-tick axis, label truncation with `<title>`, and the 12-colour palette for light and dark themes;
  - column, bar, line and pie charts, with a legend for more than one series;
  - a hidden data table, a note for an empty or non-positive pie, and drillable categories.
- [x] 3.5 Component tests: table formatting, crosstab with totals and the cap, each chart's marks, legend and hidden table, and the error messages.

## 4. Builder and viewer

- [x] 4.1 `FieldTree` draggable mode (the `application/x-quackui-field` payload; a hierarchy maps to its top level). The model page keeps working.
- [x] 4.2 `DropZone`:
  - accepts by kind with caps, and shows a refusal message;
  - chips can be removed, and moved with buttons or Alt+Arrow;
  - a searchable "Add field" dropdown.
- [x] 4.3 Filter editor:
  - operators by dimension kind;
  - a value checklist from a dimension-only query (limit 500, with a "more values" note);
  - number and date inputs;
  - prompt label and required flag.
- [x] 4.4 `ReportBuilderPage` (`/reports/:id/edit`):
  - definition reducer, add-block toolbar, and the block menu (title, width, move, remove, settings: sort, top N, totals, chart type);
  - report filter bar, debounced live blocks, and save with revision;
  - stale-revision dialog and invalid-report problems on chips;
  - move `main.tsx` and the test helpers to data routers; `useBlocker` with a confirm dialog, plus `beforeunload`;
  - `RequireRole` (editor) on the edit route.
- [x] 4.5 `ReportViewPage` (`/reports/:id`):
  - prompt bar with URL answers (`p.<id>`): validation, an ignored-answers notice, clear (`null`) for optional prompts; blocks waiting on required prompts;
  - per-block drill state and breadcrumb;
  - refresh that bypasses the cache;
  - Edit, Duplicate and Delete for editors.
- [x] 4.6 `ReportsPage` (replaces the coming-soon page): list with model, last editor and time; a New report dialog (name and model) for editors and admins; routes in `App.tsx`.
- [x] 4.7 Web tests:
  - list by role, create flow;
  - builder: Add field into each zone, measure refused on rows, the pie rule, save and stale revision, unsaved-changes confirm (link and back);
  - a viewer opening the builder URL sees not-authorised;
  - viewer: required prompt gating and URL answers (malformed, wrong type, cleared, default replaced), drill and breadcrumb, and refresh sending `cache: "refresh"` only for the refresh fetch.

## 5. Docs and end-to-end

- [x] 5.1 Docs:
  - README "Reports" section (blocks, filters and prompts, drill, totals, roles, model in use);
  - AGENTS layout line for `packages/report`;
  - `packages/report/README.md`.
- [x] 5.2 E2E:
  - An editor builds "Sales overview" with a table (top 5), a column chart and a crosstab with totals, with a Year prompt, and saves. One field is added by real drag-and-drop.
  - A viewer opens it, answers the prompt, sees data, drills Year → Quarter and back, and has no Edit action.
  - An admin deleting the Retail model gets `model_in_use`.
- [x] 5.3 Smoke: create, get and delete a report on the smoke model through the API.
- [x] 5.4 Full `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh` on a clean stack, lint and typecheck.
