# Tasks: models and reports as code

## 1. Shared contracts and pure helpers

- [x] 1.1 `packages/shared/src/definitions.ts`: `DEFINITIONS_FORMAT`, limits, bundle schemas (sources with unique keys, models, reports, folder paths, bundle drill-through reference, strict image block without `imageId`), export request, import request (`bundle` string, `sourceMap`, `folderMap` with non-empty unique-ignoring-case `from`, `planId`), plan and import result schemas; export from `index.ts`
- [x] 1.2 Add `definitions.export` and `definitions.import` to the audit actions in `packages/shared/src/audit.ts`
- [x] 1.3 `packages/report/src/definitions.ts`: `canonicalJson`, code-point name comparators, `sourceKeyOf` with `#n` de-duplication, `applyFolderMap` (whole names, ignoring case, longest prefix), report definition export (ids → refs, drop image ids, drop dangling drill-throughs) and import (refs → ids, carry image ids, warnings), model/report normalisation for comparison
- [x] 1.4 Unit tests for 1.1 and 1.3: determinism and ordering, key de-duplication, folder map cases, reference rewrite both ways, strict image block, normalisation

## 2. Factor model and report saves

- [x] 2.1 Factor model create/update bodies into exported `createModelTx`/`updateModelTx` in `apps/api/src/models/routes.ts` (callers take `lockRowSecurity`; import marks audit entries by wrapping `ctx.audit`); routes call them; existing model tests green
- [x] 2.2 Factor report create/update into exported `createReportTx` (preallocated `id`) / `updateReportTx` (`keepCharts`) and tags into `setTagsTx` in `apps/api/src/reports/routes.ts`; routes call them; existing report tests green

## 3. Export

- [x] 3.1 `apps/api/src/definitions/export.ts`: resolve the selection (`all` = every model and shared report; ids: 404 unknown, 400 private, 400 empty), include reports' models, refuse unsupported charts (409), build source keys, folder paths, rewritten definitions, tags; sort and serialise
- [x] 3.2 `POST /api/definitions/export` with headers, `definitions.export` audit before responding; wire `definitionsRoutes` into `app.ts`; token route `admin:read`
- [x] 3.3 Integration tests: content without ids/timestamps; byte-identical repeat; description change touches one entry; Postgres without secrets; upload key without uuid and `#2`; image without id; drill-through by name and dangling dropped; report brings model; `all` excludes private; private 400; unknown 404; empty 400; unsupported chart 409; audit entry; editor 403

## 4. Preview and import

- [x] 4.1 `apps/api/src/definitions/plan.ts`: parse bundle text (size, JSON error position, format, schema, limits, key consistency), take locks in D5 order, bind sources (map, default rules, readiness), map folders (depth, folders to create), match models and reports ignoring case, duplicates, resolve report models and drill-throughs (incl. self), unchanged detection, warnings (new model, images), plan id over D8 inputs
- [x] 4.2 `apps/api/src/definitions/import.ts`: run items through the factored save functions — preview with per-item savepoints turning any `HttpError` into item problems and rolling back at the end; apply recomputing plan id (409 `plan_changed`), refusing plans with problems (400), creating folders with `folder.create` audit marked imported, saving models then reports with preallocated ids and tags, `definitions.import` audit only when something changed
- [x] 4.3 Routes `POST /api/definitions/import/preview` (`admin:read`) and `POST /api/definitions/import` (`admin:write`), 40 MB body limit; long route timeout for `/api/definitions/*` in `apps/web/server.ts`
- [x] 4.4 Integration tests: preview changes nothing and records nothing; round trip all unchanged incl. legacy chart; malformed/other format/limit 400; missing column; unknown field; alias change; row rule confirmation; column protection conflict alongside other items; model-has-problems on report; source default match (data, postgres case, single upload), map, unbound, not ready; folder prefix, longest prefix, whole names, ignoring case, created, too deep; model update adds version; duplicate after mapping; report on target model; unknown model; drill-through between two new reports; self drill-through; dangling drill-through; tags-only update keeps revision; image kept / new image warning; plan changed 409 (report save and tags change); problems 400; failure saves nothing; audit entries marked imported and counts; no-op import records nothing; nothing deleted; `admin:read` token preview ok import 403; `admin:write` token all ok; editor 403

## 5. Web page

- [x] 5.1 `definitions` File page at `/admin/definitions` (admin in `FILE_MIN_ROLE`), File menu item, `workspace.openFile` admin guard, routes test; audit labels for the new actions and `imported`; API client functions
- [x] 5.2 `DefinitionsPage`: export picker (models; shared reports with folder paths via folders), Select all, Download; import with file picker, source map table, folder map rows, Preview, items with actions/problems/warnings, Import only for a current problem-free preview, edits clear the preview, 409 message, success summary and query invalidation
- [x] 5.3 Web tests: menu item admin-only and not-authorised for editors; export downloads; preview shows actions and disables Import on problems; editing a map disables Import; import posts the plan id; 409 message

## 6. Finish

- [ ] 6.1 E2E: export a report, import it with a folder map into a new folder; screenshots of the page (light and dark)
- [ ] 6.2 Lint, typecheck, unit/integration tests and e2e pass
