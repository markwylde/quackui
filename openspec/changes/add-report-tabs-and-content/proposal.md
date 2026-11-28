# Proposal

## Why

A report is a single page of data blocks. Authors cannot split a report into pages, repeat a layout for each region or year, or add explanations, headings and logos.

## What Changes

- Add up to 10 named **tabs** per report.
- Add **sections**: break a tab by one dimension, repeating its layout for each value.
- Add **text blocks** with a safe Markdown subset.
- Add **image blocks** from uploaded, size-limited PNG, JPEG or WebP files; no remote URLs and no SVG.
- Change the block limit from 20 per report to 20 per tab and 60 per report.

## Capabilities

### New Capabilities

- `report-content`: tabs, sections, text blocks and image blocks.

### Modified Capabilities

- `reports`: report storage and block count limits.
- `query-engine`: queries partitioned by a section dimension.
- `report-runs`: runs cover all tabs, sections and content.
- `report-export`, `report-delivery`, `report-alerts` (introduced by earlier changes): tabs, sections and content in files and alerts.
- `browser-commands`: commands cover the new features (introduced by `add-browser-command-api`).

## Impact

Apply order: ninth and last. Depends on all earlier ones: folders, row-level security, SSO, export, delivery, relative dates, calculated fields and conditional formatting. Apply and archive `add-folders-and-permissions` first in particular: the `Report storage` text here includes its folder rules. Export builders and the PDF renderer payload change too.

Report schema, layout, validation, query building and shaping; query engine; a new image table with upload and download routes; builder, viewer and run documents; refresh batch size; browser commands. Existing reports open as one tab.
