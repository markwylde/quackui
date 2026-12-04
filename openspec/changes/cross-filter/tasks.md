# Tasks

## 1. Model (packages/shared, packages/report)

- [x] 1.1 Add `crossFilter` and `ignoreCrossFilters` to data blocks and the `crossFilters` write feature; verify with unit tests for parsing and `writeFeaturesUsed`
- [x] 1.2 Add `crossfilter.ts` with `Selections`, `toggleSelection`, `applySelections` and `activeSelections`; keep the settings through Turn into; verify with unit tests (same tab only, opt-out, source untouched, stale selections ignored, identity kept)

## 2. Viewer and builder (apps/web)

- [x] 2.1 Hold selections in the report viewer, pass the viewing definition to loading, refresh and export, and swap drill for selection in sending blocks (tables, crosstabs, charts) with a pressed state; verify with component tests
- [x] 2.2 Add the Filtered by bar with per-selection remove and Clear all; verify with component tests
- [x] 2.3 Add the two toggles to the Properties pane and to `blocks.setProperties`, plus a `reports.crossFilter` view command; verify with tests

## 3. Integration

- [x] 3.1 Run lint, typecheck and `scripts/test.sh` and verify all pass

## Workflow follow-up

- Archive the change after the PR merges.
