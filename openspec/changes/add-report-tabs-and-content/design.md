# Design

## Context

A definition is `{ filters, layout, blocks }`; all block types share id, title, layout, filters and sort. `blockQueries` turns a block into one query (four for a crosstab with totals). The refresh batch allows `MAX_REPORT_BLOCKS * 4` specs. Uploads exist only for DuckDB sources. See proposal.md.

## Goals / Non-Goals

**Goals:** existing reports need no migration; sections cost one query per block part, not one per value.

**Non-Goals:** nested or multi-dimension sections, section subtotals across blocks, blocks outside the repeat (section report headers or footers), field values inside text, page breaks and print layout, per-tab filters or layout modes, Markdown tables or raw HTML, image editing or re-encoding.

## Decisions

### D1. Flat blocks with `tabId`
`tabs: [{ id, name, section?: { field, dir } }]` plus `tabId` on each block. A read-time upgrade adds one tab "Page 1". Block ids stay unique across the report, so drill state, run queries and commands keep working. Nesting blocks in tabs would change all of them. Overlap, grid compaction, reading order and bounds apply per tab.

### D2. Block union
`text { markdown }` and `image { imageId | null, alt, decorative, fit }` join the union with only id, title, layout and tab. Code that assumes filters, sorts or fields narrows with an `isDataBlock` guard.

### D3. Sections as partitioned queries
Add `QuerySpec.partition?`. The partition counts as a requested dimension everywhere: field resolution (including calculated dimensions), grouping tables, root selection for dimension-only and distinct-count queries, the semi-additive check (a partition on the `over` date means no latest-date reduction) and its `PARTITION BY`, and row-level security reachability and the open-table exception. So a partition on a table that isn't open can never take the unfiltered fallback. A partition equal to a requested dimension isn't added twice. Alternative considered: one filtered query per value, up to 2,000 per tab.

Limits need two numbers. `QueryService.execute` currently reads `compiled.limit + 1` rows and derives `truncated` from that. For a partitioned query, `spec.limit` becomes a per-partition limit applied in SQL with window functions over each partition after measure filters, and the read limit is the server row cap. A hidden marker column says whether a row's partition was cut, so no extra rows are read; the service drops the column and records those values in `limitedPartitions`, separate from `truncated`; runs store it with the result. Crosstab blocks send no limit to SQL today (`pivot` cuts row tuples), so Max rows is applied by `pivot` to each section's row tuples. Crosstab total queries use the same partition, so totals are per section.

One pure function in `packages/report` unions partition values over the tab's results, sorts them and splits the rows. The viewer and run document apply the 100-section cap; file builders don't. A block already showing the section dimension keeps that column and offers no drill on it. Off-screen sections render lazily. Report and block filters apply before partitioning. `truncated` can't be attributed to a section, so it marks every section of that block incomplete. Bump `ENGINE_VERSION`.

### D4. Batch size
`MAX_QUERY_BATCH_SPECS` becomes 240. The view-wide midnight recalculation from `add-relative-date-filters` covers every loaded tab: it drops results cached for tabs not in the batch, so they reload. Request, response and deadline limits are unchanged; a very large report can hit them and gets the existing batch error.

### D5. Markdown
A small parser in `packages/report` produces a node tree rendered as React elements, with no `innerHTML` path. Alternative: a full Markdown library plus a sanitiser, with a much larger surface.

### D6. Images
Table `report_images (report_id fk cascade, id uuid, mime, bytes bytea, width, height, size, created_by, created_at, primary key (report_id, id))`. Postgres keeps backup, cascade and duplication simple. Routes: `POST /api/reports/:id/images` (editor role, CSRF, streamed size cap, multipart through the web proxy) and `GET /api/reports/:id/images/:imageId` behind the report view check, with the sniffed `Content-Type`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: inline` and private caching. Magic bytes and header dimensions are checked. EXIF metadata is kept, and the upload dialog says so. An hourly job deletes images over 24 hours old that neither the definition nor a retained run references; the grace period protects unsaved drafts and undo. Quotas count all stored images; the upload transaction locks the report row (`FOR UPDATE`) before checking them. Duplicating copies only images the source's current definition references, keeping their ids, not images held just for old runs.

Access follows `add-folders-and-permissions`. The upload's role gate answers 403 before any lookup. After it, a report the caller can't view answers 404, and an editor with view but not edit gets 403. Download of a hidden report's image answers 404.

### D7. Compatibility
Add `reportContent` to `writeFeatures` (introduced by `add-relative-date-filters`), used when a stored or submitted report has more than one tab, a renamed or sectioned tab, or a content block. Older clients can still save plain single-tab reports. A section may use a calculated dimension, validated like any dimension and counted for `calculations`.

### D8. Export, delivery and alerts
- Every export builder narrows with `isDataBlock` before `blockQueries`, and orders tabs first, then `readingOrder` within each tab.
- CSV and XLSX write a sectioned block as one flat table or grid with the section dimension first. A crosstab's columns are the union over sections; totals and Max rows stay per section. Files include every returned section value.
- PDF draws tabs and sections like the viewer, with its 100-section cap. The renderer keeps its isolation: after authorising the export, the API loads only the images referenced by the exported definition or run, for that report, and passes their bytes inline in the render payload, which the page turns into blob URLs. The payload limit allows for 20 MiB of images plus encoding overhead. No renderer route, token or network exception is added.
- Conditional formatting scale ends use all rows of the block across sections, so equal values look alike.
- Delivered files follow these rules, under the same recipient protection. Images and text travel only inside files. Alerts evaluate a sectioned block's rows across all sections, and any `limitedPartitions` or Max rows cut counts as incomplete.

## Risks / Trade-offs

- [Many sections times many blocks can overwhelm the browser] → 100-section cap and lazy rendering.
- [The row cap is shared across sections] → explicit incomplete warning.
- [A PDF payload with images is large] → bounded by the per-report quota and the export size and time limits.
- [Images enlarge database backups] → 20 MiB per report.
- [Archive order] → the `browser-commands` delta assumes `add-browser-command-api` is archived first, and `reports` text assumes the other unarchived report changes are.

## Migration Plan

The release adds the image table. Rolling back the app leaves the table unused, but reports saved with the new features need the new version to open correctly.
