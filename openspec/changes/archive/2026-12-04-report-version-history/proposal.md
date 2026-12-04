# Proposal

## Why

Saving a report overwrites its previous definition, so a mistake found after the editor is closed can't be undone (issue #43). Undo history only lives in one editing session.

## What Changes

- Every save that makes a report revision (create, update, duplicate's revision 1, restore) keeps a snapshot of the report's name, description and definition, with who saved it and when.
- Editors can list a report's past revisions, compare any of them with the current one, and restore one. A restore is a new save: it bumps the revision, is checked against the model's current version, the restorer's column access and the report's images, and is audited as `report.restore`. It is exempt from the editor round-trip checks (chart write version, write features), since the server copies a definition it stored.
- `QUACKUI_REPORT_REVISIONS` (default 50, 1–1000) limits how many revisions are kept per report, the current one included; older ones are dropped when a save goes over it.
- Images a kept revision uses are kept by the image cleanup, so a restore never loses its pictures. Upload limits count only images the current definition uses and recent uploads, so history and runs never block uploads.
- History stays with the report when it moves, like its runs.
- A **Versions** tab in the report's bottom pane lists revisions with author and time, shows the changes between a revision and the current one, and offers Restore to editors. A restore made while the builder is open reloads it.
- Browser commands to list, compare and restore revisions.

Not changed: moving a report (not a save, no revision), run definitions, undo history within a session.

## Capabilities

### New Capabilities

- `report-versions`: Keeping, listing, comparing and restoring a report's past revisions, and their retention.

### Modified Capabilities

- `reports`: Report revisions now keep a snapshot of each save.
- `report-content`: Image limits count only images in use or recently uploaded; kept revisions keep their images.
- `access-control`: A move keeps the report's revision history.
- `audit-log`: Restoring a report is recorded.
- `browser-commands`: Commands for report versions.

## Impact

- `apps/api`: migration `0022_report_revisions.sql` (table, backfill of each report's current revision), revision writes in report create, update and duplicate, new routes under `/api/reports/:id/revisions`, image purge and quota, config and token scopes, audit action.
- `packages/shared`: revision schemas, `report.restore` audit action.
- `packages/report`: pure comparison of two report revisions.
- `apps/web`: Versions tab, compare and restore, editor reload, browser commands, audit label.
- `docker-compose.yml`, `.env.example`, `README.md`.
