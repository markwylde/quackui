# Tasks

## 1. Query compiler

- [x] 1.1 Add column access, protection and API schemas to `packages/shared`, masked result columns and the `column_masked` batch code; verify with schema tests and typecheck
- [x] 1.2 Add `visibleModel` to `packages/query` (dimensions, measures, semi-additive, calculations, hierarchies, masked set); verify with unit tests, including transitive, invalid and untokenizable formulas
- [x] 1.3 Make column access a required input of `compile`: resolve against the visible model, render masked fields as NULL, refuse filters on them, redact shown parameters of rules on such columns, bump `ENGINE_VERSION`; verify by running SQL for hidden ids, `~aggregation`, masked dimensions, measures, calculations, latest-period measures, partitions, multi-pass queries, joins and row rules on protected columns

## 2. Access and storage

- [x] 2.1 Add the migration and resolve column access with row access in one statement; verify with integration tests of grants, Everyone, membership, admins and group deletion
- [x] 2.2 Cover column access in the access key and the result cache key; verify with run data and cache tests
- [x] 2.3 Add the admin API with token scopes and the model save guard; bump revisions on group deletion; verify with tests of permissions, token scopes, validation, revision bumps and 409 `column_protection_conflict`

## 3. Enforcement in the API

- [x] 3.1 Serve visible definitions from model detail and versions, and withhold columns and statistics in source detail; withhold labels of withheld runs; verify with a test that hidden names and values are in no response, old versions and SQL preview included, and that policy changes apply to the next request
- [x] 3.2 Use the visible model in runs, exports and alerts, and say in deliveries that columns are masked, and treat the model as restricted in delivery authorization; verify with tests of mixed batches, manual and scheduled runs, CSV and XLSX exports, alerts and history
- [x] 3.3 Refuse new references to hidden fields when saving reports and alerts on fields the saver lacks; verify with tests

## 4. Interface

- [x] 4.1 Add the Column security editor, Preview as user and browser commands; verify with component tests
- [x] 4.2 Show "•••" in tables, crosstabs, charts, print and exports, notices, value list text and block errors; verify with component tests
- [x] 4.3 Document column security in `README.md`
- [x] 4.4 Add an e2e test with light and dark screenshots
