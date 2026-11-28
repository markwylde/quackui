# Tasks

## 1. Resolver and engine

- [ ] 1.1 Add the period token parser and pure resolver in `packages/shared`; verify table tests for every form, Monday weeks, leap years, year boundaries, DST and zones
- [ ] 1.2 Add `in_period`, `timeZone`, `asOf` and `resolvedPeriods` to the contract; validate in `resolve()`, rewrite in `plan()`, cover batch and preview, and bump the engine version; verify engine and API tests for refusal on text dimensions and date measures, timestamps, cache rollover with an injected clock, no stale `resolvedPeriods` from a shared cache entry and one instant per batch; document in the query README

## 2. Reports

- [ ] 2.1 Extend report schema, validation, prompt answers, `blockQueries` and the `writeFeatures` guard with `relativeDates`, declared by the web app and browser commands; verify legacy reports parse and undeclared saves get 409 `unsupported_write_features` with the report unchanged
- [ ] 2.2 Add the report time zone property, filter and prompt controls, date summaries and view-wide midnight recalculation; verify component tests for keyboard use, URL round trips, the browser-zone default on new reports, invalid URL answers ignored with a notice, a drill across midnight and a failed recalculation

## 3. Runs

- [ ] 3.1 Add the migration and fix zone and instant per run; verify integration tests for schedule zone, midnight crossing, relative answers and old runs
- [ ] 3.2 Show resolved dates in run documents and the zone wording in the schedule dialog; verify component tests

## 4. Export and delivery

- [ ] 4.1 Use one instant per live export, add the screen-date notice and period details to XLSX, PDF payload and Print, and use recorded dates for run exports; verify export tests across midnight and for an old run
- [ ] 4.2 State dates only in data-carrying messages; verify delivery tests for full and link-only messages and that a moving period keeps `on_change` state

## 5. Commands and integration

- [ ] 5.1 Update browser commands, help and README; verify command and coverage tests
- [ ] 5.2 Add a Playwright flow for a period prompt and run; run typecheck, lint, `scripts/test.sh` and `scripts/e2e.sh`
