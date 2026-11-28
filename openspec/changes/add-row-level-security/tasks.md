# Tasks

Requires change 1, `add-folders-and-permissions`.

## 1. Compiler

- [ ] 1.1 Add the required row filter input and canonical form (D3, D6); verify unit tests for ordering, deduplication and unrestricted equivalence
- [ ] 1.2 Apply the predicate to every pass with required joins and refusal (D4); verify DuckDB tests for union without double counting, multi-fact, snowflake, totals, semi-additive, unmatched keys, unreachable facts, `none` returning zero rows for measure-only and grand-total queries, rule dimensions resolving only from the model, and a derived distinct count that needs the fallback only because of a rule table
- [ ] 1.3 Handle dimension-only queries and open tables (D5) and update `packages/query/README.md`; verify value-list and refusal tests, including that open fields joined through a closed root or intermediate table return no unfiltered pairs

## 2. Rules and API

- [ ] 2.1 Add the next free migration and admin routes for rules, with validation and per-user preview; verify API tests including 403 for non-admins and a policy revision bump on every change
- [ ] 2.2 Resolve the filter in `QueryService` for run, batch, preview and prepare, include it in cache keys and bump the engine version; verify cache isolation and rule-change tests, and that a refused block in a batch leaves the others answered
- [ ] 2.3 Guard model saves (D9) and group deletion; verify `row_rule_conflict`, confirmation and query-time `row_security_invalid` tests
- [ ] 2.4 Omit secured tables' statistics for non-admins, make wire `rowCount` optional and add `rowScope` (D10); verify API tests, including a secured model the caller cannot see, and that the Sources page parses the response
- [ ] 2.5 Add overlap detection and acknowledgement (D11) to enable, grant and model save; verify each overlap scenario, including a concurrent enable and grant

## 3. Runs

- [ ] 3.1 Execute runs with `run_as`'s filter and record `access_key`; verify manual, scheduled, ownership-change and mid-run rule-change tests
- [ ] 3.2 Implement `rowAccess` and the access key (D7); verify tests that rule, open-table, join, source-binding and rule-dimension changes alter the key, that an enabled model with no rules is `restricted`, that a never-secured model keeps one key across model edits, and that errors deny
- [ ] 3.3 Implement `canViewRunData` and apply it to run list errors, detail, start and cancel responses, results and logs; verify each run data access scenario, including runs recorded before this change, and that protected fields are absent from every response

## 4. Web and documentation

- [ ] 4.1 Add the Row security editor, warnings, confirmations, overlap acknowledgement, preview and schedule ownership wording; verify component tests
- [ ] 4.2 Add limited-data, no-data, refused-block and withheld-run states; verify component tests
- [ ] 4.3 Extend browser commands; verify the command coverage test passes
- [ ] 4.4 Document semantics, limits and rollback caution in the README; verify it covers D2, D5, D7, that the same data in another file is not detected as overlap, and the non-goals

## 5. Integration

- [ ] 5.1 Add a sentinel-row test over every data-returning route and browser data command as restricted and ruleless users; verify no sentinel appears
- [ ] 5.2 Run `scripts/test.sh`, typecheck, lint, `scripts/smoke.sh` and `scripts/e2e.sh`; verify all pass
