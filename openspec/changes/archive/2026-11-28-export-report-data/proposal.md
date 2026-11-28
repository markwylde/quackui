# Proposal

## Why

QuackUI has no way to get data out: no CSV, Excel, PDF or print. People need report results in other tools, and scheduled delivery needs files that the server can produce without a browser tab.

## What Changes

- Export a table, crosstab or chart block's data as CSV or XLSX.
- Export a whole report as XLSX (one sheet per data block) or PDF.
- Export from the live report (current draft, prompt answers and drill) and from a run snapshot (the stored results).
- Add **Print**, which prints a print layout of the report with the browser's print dialog.
- Text that a spreadsheet could execute as a formula is neutralised in CSV and written as plain text in XLSX.
- Every file says when its data is incomplete.
- Files are produced by the API. PDFs are drawn by a new internal `renderer` service running headless Chromium.
- Correct the README "Status" paragraph, which still says reports and runs are "next".

## Capabilities

### New Capabilities

- `report-export`: downloading and printing report and run results, including file contents, safety, completeness notices and limits.

### Modified Capabilities

None.

## Impact

- New `packages/export` (CSV and XLSX writers, export document shaping). Value formatting moves from `apps/web` to `packages/report` so the API and browser share it.
- `apps/api`: export routes for reports and runs. `apps/web`: ribbon actions, block menu items, print layout, a render-only entry page, browser commands.
- New `apps/renderer`, `docker/renderer.Dockerfile` and a Compose service; a larger install (Chromium). One-command startup is unchanged.
- New `QUACKUI_EXPORT_*` settings. No database changes.
- Apply order is fixed, and each change depends on all earlier ones: 1 `add-folders-and-permissions`, 2 `add-row-level-security`, 3 `add-oidc-sso`, 4 **`export-report-data`**, 5 `add-scheduled-delivery-and-alerts`, 6 `add-relative-date-filters`, 7 `add-calculated-fields`, 8 `add-conditional-formatting`, 9 `add-report-tabs-and-content`.
- Export uses the folder, model-use and row-security checks from changes 1 and 2. Changes 6–9 add their own export requirements and tasks.
