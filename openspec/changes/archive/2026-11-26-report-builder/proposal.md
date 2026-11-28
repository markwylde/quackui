# Proposal

## Why

QuackUI can now answer questions about a model correctly, but only through a JSON API. The point of the product is the report builder: open a model's field tree, drag fields onto a canvas, and get tables, charts and crosstabs that the team can open, filter and drill into. Runs and schedules (the next change) also need a saved report to run.

## What Changes

- **Reports**, stored in Postgres. A report belongs to one model and holds a name, a description, report-level filters (some of them *prompts* that ask the viewer for values) and an ordered list of blocks. Reports are team content:
  - every signed-in user can list, open and run them;
  - editors and admins can create, edit, duplicate and delete any report.
  Saves are optimistic: a save based on an outdated revision is rejected with 409. Saving checks that every field the report uses exists in the model's current version.
- **Blocks**. Each block is a view over one query-engine result, or, for crosstab totals, a few results. A block has its own filters on top of the report's.
  - **Table**: ordered columns (dimensions and measures), sort and top N.
  - **Chart**: column, bar, line or pie. A category dimension, an optional series dimension, one or more measures, sort and top N. Charts are drawn with in-house SVG; no chart dependency is added.
  - **Crosstab**: row dimensions, column dimensions and measures, pivoted in the browser. Optional row, column and grand totals come from extra queries at the coarser grain, so averages, distinct counts and stock levels total correctly.
- **Report builder** (`/reports/:id/edit`):
  - The model's field tree sits on the side. Fields are dragged onto a block's drop zones (columns, category, series, values, rows, filters) or added with keyboard-accessible menus.
  - Blocks re-query as they change, can be added, removed, reordered, retitled and sized (full, half or third width), and show the query engine's problems inline.
  - Filter values are picked from the dimension's actual values, which are read through the existing query API.
- **Report viewer** (`/reports/:id`):
  - Prompts are answered before blocks run.
  - Dimension values that belong to a hierarchy can be drilled down to the next level, filtered to the clicked value, with a breadcrumb to drill back up. Drill state is per viewer and is never saved.
  - A refresh bypasses the cache.
- **Shared report logic** (new pure package `packages/report`). It turns a report, prompt answers and drill state into query specs; pivots crosstab results; and shapes chart series. The browser uses it now, and server-side runs will reuse it in change 5.
- **Reports page** replaces the "coming soon" placeholder. It lists reports with their model, last editor and update time, and offers New report and Duplicate to editors and admins.
- **API**: `GET/POST /api/reports`, `GET/PUT/DELETE /api/reports/:id`, `POST /api/reports/:id/duplicate`; migration `0005_reports.sql`.
- **Models in use**: deleting a model that reports still use is refused with 409 `model_in_use`, naming how many reports use it.

## Capabilities

### New Capabilities
- `reports`: report storage, access and revisions; block types and how each becomes queries; filters and prompts; drill; and the builder, viewer and list screens.

### Modified Capabilities
- `semantic-models`: Model access by role. A model used by reports can't be deleted until those reports are deleted.

## Impact

- **New package:** `packages/report`.
- **API:** `apps/api/src/reports/` (routes) and migration `0005_reports.sql`. The model delete gains a usage check.
- **Shared contracts:** `packages/shared/src/reports.ts`.
- **Web:**
  - New pages: reports list, builder and viewer.
  - New components: report blocks, SVG charts, a crosstab grid, drop zones, a filter editor and a prompt bar. The field tree is reused from the model screens.
- **Tests, e2e and smoke:** tests cover the new code. The e2e and smoke checks build and open a report.
- **Docs:** README and AGENTS layout.
- **Out of scope:**
  - Running reports on the server, run history, snapshots and schedules (change 5).
  - Export to PDF or Excel.
  - Per-report sharing lists or private reports.
  - Free-form pixel layout (blocks flow on a grid).
  - Calculated fields and formulas.
  - Conditional formatting.
  - Drill-through to row-level detail.
  - Moving a report to a different model.
