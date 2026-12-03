# Tasks

## 1. Shared contracts

- [x] 1.1 Add `KpiBlockSchema` (measure, target, comparison, better, format, strict conditional without scale) to `packages/shared/src/reports.ts`; add it to `BlockSchema`, `DataBlockSchema`, `DataBlock` and `BLOCK_TYPE_NAME`
- [x] 1.2 Add the `kpiTiles` write feature and detect KPI blocks in `writeFeaturesUsed`; the client declares it through `CLIENT_WRITE_FEATURES`
- [x] 1.3 Add `parseQueryPeriod` with `prior:` / `yearago:` derived tokens, their resolution (D3) and labels in `packages/shared/src/periods.ts`; leave `parsePeriod` unchanged
- [x] 1.4 Add `comparison` to `RUN_PARTS`
- [x] 1.5 Unit tests: KPI schema defaults and refusals, write feature detection, derived period parse/resolve/label (month clamp, quarter clamp, todate, previous, last n, weeks a year earlier, range, leap day)

## 2. Report package

- [x] 2.1 `readiness`, `blockFields` (measure, target, comparison field), `parts` (`value` part), `drill` (not drillable), `truncation`, `turn` (exclude KPI) and `fieldUses` handle `kpi`
- [x] 2.2 `blockQueries` builds `main` and `comparison` specs for a KPI, shifting every period filter on the comparison field, or reports a comparison problem (D2)
- [x] 2.3 Sections: `sectionSplitter` splits `comparison` like `main`; `tabSections` takes section values from `main` and `comparison`
- [x] 2.4 Validation: measure/target/comparison field checks, date dimension, relative period, highlight rule checks naming the block
- [x] 2.5 `kpiValues` shaping (D4) and KPI highlight rule matching
- [x] 2.6 Edit helpers in `edit.ts`: new KPI block, `value` zone (single measure), drop and remove
- [x] 2.7 Alerts: `alertMeasures` covers KPI measure and target; an empty value meets no condition
- [x] 2.8 Unit tests for queries, validation, shaping, sections, editing and alerts

## 3. Query engine and API

- [x] 3.1 `packages/query` (spec validation and plan) uses `parseQueryPeriod`, resolving derived tokens and recording their dates
- [x] 3.2 Migration `0021_kpi_run_part.sql` adds `comparison` to `run_queries.part`
- [x] 3.3 Runs, exports and share links carry the `comparison` part; PDF row notices in `export/service.ts` handle KPI
- [x] 3.4 Integration tests: saving a KPI report (with and without `kpiTiles`), invalid KPI save, a run storing both parts with period dates

## 4. Export

- [x] 4.1 KPI branch in `packages/export/src/document.ts` (D6), including sections
- [x] 4.2 Tests for the KPI export table in CSV and XLSX

## 5. Web app

- [x] 5.1 `KpiView` rendering value, target, % of target, previous, change, cue and highlight; light and dark
- [x] 5.2 `BlockView` (parts incl. `comparison`), `ReportTabPage` part list, canvas insert menu, outline, context menu (no Turn into), drop zone, print layout, `RunDocument` part label, `RunsPage` type label handle KPI
- [x] 5.3 Properties: value format, target, comparison, better direction, highlight rules
- [x] 5.4 Browser commands: `kpis.add`, KPI settings and help text
- [x] 5.5 Component tests for the view and properties

## 6. End to end

- [x] 6.1 E2E: build a KPI with a target and comparison, view it, export it; capture light and dark screenshots
