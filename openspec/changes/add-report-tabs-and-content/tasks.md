# Tasks

## 1. Tabs

- [ ] 1.1 Add tabs, `tabId`, the read upgrade, limits, per-tab layout, `reportContent` in `writeFeatures` and validation; verify legacy, limit, layout and undeclared-save (409 `unsupported_write_features`) tests
- [ ] 1.2 Add tab edit operations with undo, the tab bar, URL state, lazy querying and error markers; verify component and keyboard tests
- [ ] 1.3 Extend Refresh Data and the batch spec limit across tabs; verify a 60-block batch test, coordinated failure behaviour and a first tab switch across midnight with a `today` filter

## 2. Sections

- [ ] 2.1 Add partitioned queries and bump the engine version; verify sample tests comparing each partition with a filtered query, including top N with per-partition `limitedPartitions` kept apart from `truncated`, empties, totals, multi-fact, semi-additive (also partitioned on its `over` date), calculated partitions and caps; update the query README
- [ ] 2.2 Verify partitions against row-level security with sentinel rows: limited, no-row, unreachable, and an open-table query partitioned on a non-open table
- [ ] 2.3 Add section shaping, validation and `blockQueries` support; verify pure tests for value union, order, repeated dimension, per-section crosstab Max rows with multiple columns, drill and the 100 cap
- [ ] 2.4 Add section controls and lazy sectioned rendering in builder and viewer; verify component tests including incompatible blocks, per-section and whole-block warnings, complete-data charts, editing with no sections, drill inside a section and none on the section dimension

## 3. Text and images

- [ ] 3.1 Add text blocks, the Markdown parser, renderer and editor; verify formatting tests, hostile HTML and link tests, and that menus and commands refuse Turn into for text and image blocks
- [ ] 3.2 Add the image migration, upload, serving, quota, type checks, duplication and cleanup; verify API integration tests for roles, folder access (403 before lookup, 404 hidden, 403 view-only editor), CSRF, SVG and oversize rejection, concurrent quota, headers, retention by runs, duplication of current images only, cascade and upload through the web proxy
- [ ] 3.3 Add image blocks with upload, fit and alternative text controls; verify component tests

## 4. Runs, commands and integration

- [ ] 4.1 Make run execution and run documents handle tabs, sections and content blocks; verify integration tests for status judging, `nothing_to_run`, snapshots, stored `limitedPartitions` (with a migration) and omitted rows
- [ ] 4.2 Update the CSV and XLSX builders for tabs, content blocks and sections, plus Print; verify live and run export tests including unopened tabs, a sectioned crosstab, more than 100 sections and a content-only report
- [ ] 4.3 Pass authorised images inline in the PDF render payload and raise its size limit; verify a PDF of a historical sectioned report with a since-removed image on its second tab, refusal of another report's image, a 20 MiB image payload and unchanged renderer isolation
- [ ] 4.4 Cover delivery and alerts; verify attachments, link-only content, and alerts on sectioned blocks including a match past section 100 and a cut section
- [ ] 4.5 Add browser commands, help and README text; verify command and coverage tests
- [ ] 4.6 Add a Playwright flow building, reading and running a tabbed, sectioned report with text and an image; run typecheck, lint, `scripts/test.sh`, `scripts/smoke.sh` and `scripts/e2e.sh`
