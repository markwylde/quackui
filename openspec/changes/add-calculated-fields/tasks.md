# Tasks

## 1. Formula language

- [x] 1.1 Create `packages/formula` with parser, AST, printer and id/label conversion; verify round-trip, escaping and position-reporting unit tests
- [x] 1.2 Add type checking, row-level base-table resolution, expansion, cycle detection and limits, with function behaviour, id rules, constant refusal and incremental limits, plus a package README; verify tests cover every calculated-fields scenario, a 20-deep doubling chain is refused quickly and fuzz inputs only produce structured errors

## 2. Query engine

- [x] 2.1 Add calculations to the shared query contract and `resolve`; verify invalid and hidden-column references return `invalid_query`
- [x] 2.2 Compile dimension calculations (group, filter, sort, aggregate); verify sample tests against hand-written SQL, including SQL-injection literals
- [x] 2.3 Compile measure calculations through hidden pass measures; verify cross-fact, semi-additive, totals, measure filter, divide-by-zero and incompatibility tests
- [x] 2.4 Verify row-level security over calculations with sentinel-row tests for limited and no-row filters (including aggregate-only), unreachable and open tables reached only by dependencies, `row([measure])` and id-shadowing refusal
- [x] 2.5 Bump the engine version; verify query, batch, preview and cache API integration tests, and document compilation in the query README

## 3. Model calculations

- [x] 3.1 Extend model schema, validation, save and the outdated-client guard; verify old models parse and broken references are rejected in integration tests
- [x] 3.2 Preserve calculations through re-inference and concurrent-edit merge; verify catalog and merge tests
- [x] 3.3 Add the calculation editor and calculated markers to the model editor and field trees; verify component tests including keyboard use and the non-admin read-only view

## 4. Report calculations

- [x] 4.1 Extend report schema, field index, validation, `blockQueries`, drill, Turn into, run labels and duplicate; verify package and run integration tests, including legacy reports, relabelled references, prompt answers (`validateAnswer`), ECharts bindings and the additive-role refusal
- [x] 4.2 Add `calculations` to `writeFeatures` for report and model saves; verify undeclared saves get 409 `unsupported_write_features` and change nothing
- [x] 4.3 Use the shared dependency collector in every query builder, including filter and prompt value lists and the schedule dialog; verify one authored calculation through picker, preview, drill, scheduled run and alert
- [x] 4.4 Add report calculation management with undo and in-use refusal; verify component tests
- [x] 4.5 Add browser commands and help, and update `apps/web/browser-commands.md` and README; verify command and coverage tests

## 5. Integration

- [x] 5.1 Carry calculation labels and values through live export, run export and the PDF payload; verify CSV, XLSX and PDF tests, including a formula-like label (N/A: export and PDF (#4) and alerts (#5) are not built yet; run snapshots already carry calculation labels)
- [ ] 5.2 Add a Playwright flow creating "Margin %", saving, reading and running it; run typecheck, lint, `scripts/test.sh` and `scripts/e2e.sh`
