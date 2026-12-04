# Tasks

## 1. Storage and API

- [x] 1.1 Add migration `0022_report_revisions.sql` (table, backfill of current revisions); verify with a migration test that existing reports get their current revision with author and time
- [x] 1.2 Add `QUACKUI_REPORT_REVISIONS` to config (default 50, 1–1000), `docker-compose.yml` and `.env.example`; verify with config tests for default and bounds
- [x] 1.3 Add revision schemas (`ReportRevisionSummary`, revision list `{ revisions, limit }`, `ReportRevision`, `RestoreReportRevisionRequest` with `baseRevision`) and the `report.restore` audit action in `packages/shared`; verify with typecheck
- [x] 1.4 Record revisions on create, update and duplicate (including the replaced revision when missing), apply retention on write; verify with API tests that create writes revision 1, saves keep earlier revisions, the limit drops the oldest, duplicate starts at 1, a move writes none, delete removes them, and a gap in history is filled at the next save
- [x] 1.5 Add `GET /api/reports/:id/revisions`, `GET /api/reports/:id/revisions/:revision` and `POST /api/reports/:id/revisions/:revision/restore` with token scopes; verify with API tests for edit-only access (403 visible, 404 hidden, token scopes), unknown and dropped revisions, legacy revisions read through the schema, restore result, retention and audit entry, `stale_revision`, `already_current`, `name_taken`, `unsupported_chart`, `unreadable_revision`, invalid model fields, hidden columns, refused restores changing nothing, and a concurrent save and restore leaving one winner
- [x] 1.6 Keep images used by kept revisions in `purgeImages` and count only current and recent images in the upload quota; verify with image tests that a removed image survives purge while its revision is kept and is restorable, goes once the revision is dropped, and that history images don't block uploads

## 2. Comparison

- [x] 2.1 Add `compareRevisions` to `packages/report`; verify with unit tests for name, description, layout, tabs, blocks added/removed/changed, filters, prompts, calculations, other settings, key order and identical revisions

## 3. Interface

- [x] 3.1 Add API client calls, the builder reload on restore (remount keyed by a restore counter) and `dirty` passing, and the Versions tab (`?pane=versions`, list, compare, confirmed restore, disabled while dirty, report and builder refreshed after restore); verify with component tests for listing, comparison, restore in Reading and Editing, undo reset, the dirty state and no tab for viewers
- [x] 3.2 Add the `report.restore` audit label; verify with the audit label test
- [x] 3.3 Add `reports.revisions`, `reports.compareRevision` and `reports.restoreRevision` browser commands and coverage entries; verify with the coverage and command tests, including confirmation and `unsaved_changes`
- [x] 3.4 Document version history, its access on move and the setting in `README.md`

## 4. Integration

- [x] 4.1 Add an e2e test: edit and save a report, open Versions, compare and restore the earlier revision; capture screenshots of the Versions tab in light and dark; verify with `scripts/e2e.sh`
- [x] 4.2 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `openspec validate --all`; verify all pass

## Workflow follow-up

- Archive the change after it is merged.
