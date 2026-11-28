# Tasks

## 1. Model and evaluation

- [ ] 1.1 Add schemas and validation for rules, scales and crosstab measure formats; pass column kinds from source catalogs into report save validation; verify legacy definitions parse, a text rule on a text Min saves, and invalid type, limit, key and cue cases are rejected
- [ ] 1.2 Add the pure evaluator; verify tests for rule order, every operator, empties, case, rounding, exact large integers, long decimals and non-finite strings, unsuited result kinds, every scheme, dates, equal ranges, midpoints and totals
- [ ] 1.3 Carry formatting through edit, aggregation change, replace, duplicate and Turn into; verify edit and turn tests
- [ ] 1.4 Add `conditionalFormatting` to `writeFeatures`; verify an undeclared save gets 409 `unsupported_write_features` in an API integration test

## 2. Rendering and editing

- [ ] 2.1 Add light and dark tone and scale tokens; verify an automated contrast test of every pair at 4.5:1
- [ ] 2.2 Render in table and crosstab views, including paging, totals, run documents and forced colours; verify component tests for icons, bold and accessible text
- [ ] 2.3 Add the Properties editor with preview and undo, without re-querying; verify keyboard component tests, that removing both icon and bold is refused with an explanation, and that no query request is made

- [ ] 2.4 Add XLSX cell styles and comments from the shared evaluator, first confirming the export library supports them; verify live and run export tests including an icon-only rule, untouched values, unchanged CSV and PDF highlighting

## 3. Commands and integration

- [ ] 3.1 Add browser commands, rendered-cell inspection, help and README text; verify command and coverage tests
- [ ] 3.2 Add a Playwright flow with light and dark screenshots; run typecheck, lint, `scripts/test.sh` and `scripts/e2e.sh`
