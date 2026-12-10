# Design

## Context

`GET /api/reports` returns every report the caller can view (`SELECT` joins `reportLevels`) and already fetches each row's raw `definition` (it reads `blocks.length` without schema-parsing it). File › Reports loads that list once, filters by name on the client with `matches()`, and uses `?folderId=` for a folder's own listing. Reports have no tags or per-user state today.

## Goals / Non-Goals

**Goals:** personal favourites, shared tags, and search over a report's own displayed text, all bounded by view access and cheap enough for a self-hosted install with a few thousand reports.

**Non-Goals:** full-text indexing, searching model field labels or data, tag administration, favourites for other kinds of item.

## Decisions

### Tags are report metadata, not part of the definition
Stored as `reports.tags text[] NOT NULL DEFAULT '{}'`. Changed by `PUT /api/reports/:id/tags { tags }` → `200 { report }` (the detail, like move). `handler({ access: "editor", body })` gives the global-viewer 403 and CSRF; inside a transaction the route locks the row `FOR UPDATE` and re-runs `requireReport(tx, a, id, "edit")` (404 hidden, 403 view-only), like `PUT /api/reports/:id` and move. It leaves `revision`, `updated_at` and `updated_by` alone, so tagging never causes `stale_revision` and "Last saved" stays meaningful. Report saves, restore and move don't touch the column; duplicate copies it.

Shared schema `ReportTagsSchema`: an array of at most 50 raw strings (bounds the input), each trimmed, 1–32 chars, no control characters (`\p{Cc}`, so NUL and line breaks are rejected rather than 500ing in Postgres); then case-insensitive dedupe keeping the first; then at most 10. Eleven inputs where two are case-duplicates are therefore accepted as 10.

The request may carry `expected` (the tags the client last saw); a mismatch answers 409 `stale_tags` with the current tags, so a quick add or remove never drops someone else's change. The web app always sends it and refreshes on 409.

Audit `report.tags` only when the normalised list differs, with `details: { changes: listChanges(...) }`-style `{ tags: { from, to } }` so File › Audit log renders it under Changes. Add the action to `AUDIT_ACTIONS.edit` and the web `ACTION_LABEL`.

*Alternative considered:* tags inside the definition. Rejected: every tag change would be a revisioned save, and viewers' summaries would need definition parsing to show tags.

### Favourites are a join table
`report_favourites (user_id → users ON DELETE CASCADE, report_id → reports ON DELETE CASCADE, created_at, PRIMARY KEY (user_id, report_id))` plus an index on `report_id` for the cascade. `PUT`/`DELETE /api/reports/:id/favourite` take `access: "viewer"` (no body), call `requireReport(sql, a, id, "view")` (404 hidden), and answer `204`. `PUT` is `INSERT … SELECT … WHERE EXISTS (report) ON CONFLICT DO NOTHING`, and a `23503` from a concurrent delete maps to 404. The summary `SELECT` adds `EXISTS (… user_id = actor …) AS favourite`, so it only reflects the caller. Lists stay joined to `reportLevels`, so a favourite on a report that became hidden is simply not listed and reappears with access. Not audited.

### API tokens
`PUT /api/reports/:id/tags` → `reports:write`. `PUT`/`DELETE /api/reports/:id/favourite` → `reports:write` (a personal write, but still a write to report state; a read-only token must not change it). Update `token-scopes.ts` and the token tests.

### Content search runs in the API over text extracted from the raw definition
Pure `reportSearchPlaces(definition: unknown)` in `packages/report` walks the raw JSON defensively (no Zod parse, so a malformed or newer definition can't throw or cost a full parse) and returns `{ in, text }[]` in the order: `tab` (tab names), `title` (block titles), `text` (text blocks' visible text via `parseMarkdown`, so markup and link URLs are excluded), `image` (alt of non-decorative images), `column` (table columns' header text; legacy bare-string columns and field ids are skipped), `prompt` (prompt labels), `calculation` (calculation labels). `searchReport(query, { name, description, tags, definition })`:
- words = lower-cased whitespace split of the trimmed query; none → null (no search).
- each word must be in at least one place (name, description, each tag, each extracted place — checked per place, never across a concatenation);
- match = `name` if the name holds every word; else the first place in order `description, tag, tab, title, text, image, column, prompt, calculation` holding a word the name lacks; text shortened to ~80 chars around that word with ellipses.

`GET /api/reports?q=` (≤200 chars, else 400; blank = no search; combines with `folderId`) applies it to fetched rows and sets `match` on summaries. `ReportSummarySchema` gets `tags: string[]` (default `[]` on read), `favourite: boolean` (default false), and optional `match`; `ReportDetail` never sets `match`.

Model field labels are excluded: resolving them needs each model's version, and a column a user can't see could make a report match.

### Web
- `api.searchReports(q)` alongside `listReports` (keeps the six `queryFn: api.listReports` callers type-correct), `api.setReportTags(id, tags)`, `api.setFavourite(id, on)`.
- `ReportsPage`: non-blank search queries `searchReports(q)` (debounced 200ms for typing; key `[...REPORTS_KEY, { q }]`), showing `match` as the row's sub line ("Text: …"; name matches keep the description). Favourites toggle and Tag select filter client-side on `favourite`/`tags` (case-insensitive) and, like search, span all folders. Tag options: tags across viewable reports, deduped ignoring case, first spelling, sorted. Row: star button (aria-pressed, "Favourite <name>") that stops click, double-click and Enter propagation so the row doesn't open; tag chips. Contrast checked in dark theme via existing tokens.
- `ReportPreview`: star button in actions; Tags section with chips; for `canEdit`, remove buttons and an add input with a datalist of known tags.
- `HomePage`: Favourites panel from the cached `REPORTS_KEY` list, sorted by name, first 8, "All favourites" link to File › Reports with `?favourites=1`; hint only after the list loads.
- Mutations invalidate `REPORTS_KEY` (prefix also covers search/folder keys) and `reportKey(id)`.

### Browser commands
`workspace.filterList` gains `favourites` and `tag`; File › Reports includes them in `filters` so other lists reject them via the existing key check. The binding gains optional `loading` and `error`: after `setFilters` (which skips the debounce for command-driven changes), `filterList` waits until `loading` is false (any fetch of the list's rows, refetches included; 15 s timeout) and fails with `list_failed` when `error` is set, so `listState` right after reads the search results. `reports.list` accepts `q` (uses `searchReports`). `reports.setFavourite { reportId, favourite }` → `{ reportId, favourite }`; `reports.setTags { reportId, tags }` → `{ reportId, tags }`; editor-gated like `reports.move`; both invalidate list and report keys. Add both to the coverage manifest and help.

## Risks / Trade-offs

- [Search cost grows with report count] → bounded by the existing full-list query and a cheap raw walk; add an index-backed path later without changing the contract.
- [Tags are not versioned, so restore doesn't bring old tags back] → intentional and specified.
- [Old web clients ignore the new summary fields] → additive JSON.

## Migration Plan

New migration `0028_report_favourites_tags.sql` (additive column with default, new table and index). Rollback is dropping both; nothing else changes.
