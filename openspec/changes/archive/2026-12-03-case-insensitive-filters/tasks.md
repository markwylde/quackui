# Tasks

## 1. Contract and query engine

- [x] 1.1 Add optional `ignoreCase` to `FilterSchema` in `packages/shared`; verify with a schema test that it parses with and without the flag and that report and block filters accept it
- [x] 1.2 Carry `ignoreCase: true` through normalisation (only when truthy); verify with spec tests that `false` and absent normalise the same on any operator, `true` differs, and a text filter next to a period filter keeps the flag after planning
- [x] 1.3 Refuse a true `ignoreCase` on operators other than `contains` and `starts_with` with `filter_op`; verify with a spec test
- [x] 1.4 Render `contains` and `starts_with` with both sides lower-cased when flagged, for dimension and measure filters; verify against DuckDB with tests of both operators for mixed case, accents, `ß`, a literal `%`, nulls, a text dimension over a non-text column, unflagged staying case-sensitive, and a text Min measure filter

## 2. Reports

- [x] 2.1 Keep `ignoreCase` on the filters a report sends (report filters, block filters, answered and defaulted prompts); verify with `queries` tests
- [x] 2.2 Report `ignoreCase` on another operator as a filter problem in report validation; verify with a `validate` test
- [x] 2.3 Append "(any case)" in `filterText` and carry the setting into the prompt facts of `describeContext`; verify with describe tests for flagged and unflagged filters and an answered and a defaulted prompt
- [x] 2.4 Add the `caseInsensitiveFilters` write feature, used by any report or block filter with `ignoreCase: true`; verify with a shared write-features test and an API test that a client without the feature gets 409 `unsupported_write_features` saving over a flagged report, the stored definition is unchanged, and a declaring client saves and reads the flag back
- [x] 2.5 Add the case setting to the share-link prompt signature, treating recorded signatures without it as case-sensitive; verify with API tests that a link stops answering when its answered prompt's setting changes and that a link with an old signature keeps answering

## 3. Web

- [x] 3.1 Add the "Match case" checkbox to the filter dialog with the defaults in design D2, and "(any case)" to the filter chip; verify with web tests for a new filter, an existing unflagged filter saved unchanged, ticking the box, and switching conditions
- [x] 3.2 Extend the e2e suite with a case-insensitive `contains` filter that returns rows a case-sensitive one misses; verify with `scripts/e2e.sh`

## 4. Integration

- [x] 4.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass

## Workflow follow-up

- Archive the change after the pull request is merged.
