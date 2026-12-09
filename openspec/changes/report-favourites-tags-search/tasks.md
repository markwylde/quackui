# Tasks

## 1. Storage and contracts

- [x] 1.1 Add migration `0028_report_favourites_tags.sql`: `reports.tags text[] NOT NULL DEFAULT '{}'`, `report_favourites` with cascading foreign keys and an index on `report_id`
- [x] 1.2 In `packages/shared`: `ReportTagsSchema` (≤50 raw, trim, 1–32, no control chars, case-insensitive dedupe keeping first, ≤10), `SetReportTagsRequestSchema`, `ReportSearchMatchSchema`, `MAX_REPORT_SEARCH`, and `tags`, `favourite`, optional `match` on `ReportSummarySchema` (defaults on read)
- [x] 1.3 Add `report.tags` to the audit edit actions and the web `ACTION_LABEL`
- [x] 1.4 Unit tests for tag normalisation, limits and control characters

## 2. Content search (packages/report)

- [x] 2.1 `reportSearchPlaces(definition)` over raw JSON: tabs, block titles, text via `parseMarkdown`, non-decorative image alt, column header text (skipping bare-string columns), prompt labels, calculation labels
- [x] 2.2 `searchReport(query, report)` with per-place word matching, match precedence and snippet shortening
- [x] 2.3 Unit tests: each place, words across places, name vs. content precedence, case, markdown URLs and field ids not matched, malformed definitions, blank query

## 3. API

- [x] 3.1 Summaries return `tags` and the caller's `favourite`
- [x] 3.2 `GET /api/reports?q=` (≤200, blank ignored, with `folderId`) filters with `searchReport` and adds `match`
- [x] 3.3 `PUT /api/reports/:id/tags` → `{ report }`: row lock, edit re-check, no revision/updated_at change, audit `report.tags` with changes only when different
- [x] 3.4 `PUT`/`DELETE /api/reports/:id/favourite` → 204: view check, idempotent, FK race → 404
- [x] 3.5 Duplicate copies tags
- [x] 3.6 Token scopes for the new routes (`reports:write`) and token tests
- [x] 3.7 Integration tests: tags (validation, viewer 403, editor-without-view 404, view-only 403, no revision change, save after tagging, restore keeps tags, duplicate, audit and no-op), favourites (per user, idempotent, hidden 404 on PUT and DELETE, access lost and regained, cascade on report and user delete), search (each place, hidden reports, q too long, folderId), token scopes

## 4. Web

- [x] 4.1 API client: `searchReports(q)`, `setReportTags`, `setFavourite`
- [x] 4.2 File › Reports: server search with debounce and match line, star per row (no row open), tags on rows, Favourites toggle (also `?favourites=1`) and case-insensitive Tag filter spanning folders
- [x] 4.3 Report preview: star button and Tags section with add/remove for editors, suggestions, read-only for others
- [x] 4.4 File › Home: Favourites panel (sorted, 8 max, link to all, hint after load)
- [x] 4.5 Invalidate `REPORTS_KEY` and `reportKey(id)` after tag/favourite changes
- [x] 4.6 Browser commands: `favourites`/`tag` filters with `settled`, `reports.list` `q`, `reports.setFavourite`, `reports.setTags`, coverage manifest and help
- [x] 4.7 Update web test fixtures for new summary fields; web tests for filters, star, tags editing, match line, Home favourites, audit label and commands

## 5. Checks

- [x] 5.1 `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` pass
- [ ] 5.2 E2E via `scripts/e2e.sh` covering star, tag, content search and Home favourites, with light and dark screenshots
