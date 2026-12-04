# Design

## Context

`reports` holds one row per report with `definition jsonb` and an integer `revision` bumped by each `PUT /api/reports/:id` under a `FOR UPDATE` lock, with a 409 `stale_revision` check. Saves run `checkAgainstModel` (model validation, `hiddenFieldProblems` against the previous definition, `imageProblems`). `purgeImages` deletes images older than a day that neither the report nor its retained runs name; the upload quota counts every stored image. Models already keep immutable versions and list them in the model's pane. Run retention is an env setting (`QUACKUI_RUN_RETENTION`, also passed through `docker-compose.yml`). `ReportEditing` keeps its own saved revision, saved definition and undo history, and already reloads itself after a `stale_revision`.

## Goals / Non-Goals

**Goals:** keep a bounded history of saves per report; compare and restore through the same model, access and image checks as a save; never lose an image a kept revision needs, without letting history block uploads.

**Non-Goals:** rendering a past revision with data, field-level diffs inside a block, per-report or admin-set retention, cutting history on move, keeping history across duplicate, restoring a deleted report.

## Decisions

**D1. `report_revisions` holds kept revisions, the current one included.** Columns `report_id` (FK, cascade), `revision`, `name`, `description`, `definition jsonb`, `created_by` (FK users, set null), `created_at`; primary key `(report_id, revision)`, which also serves retention and the purge lookup (no extra index). Create, update, duplicate and restore insert the new revision in the same transaction as the `reports` write. Before an update or restore, the replaced revision is inserted from `reports` with `ON CONFLICT DO NOTHING`, so a gap left by running an older build is closed at the next save. The migration backfills each report's current revision (author `updated_by`, time `updated_at`).

**D2. The current revision comes from `reports`.** The list query merges `reports`' current revision (name, `updated_by`, `updated_at`) with older rows from `report_revisions` (`revision < current`), and reading the current revision number reads `reports`. So the current one is always listed and readable even with a gap.

**D3. Retention on write.** After inserting, delete that report's revisions with `revision <= new - limit`. No job: the work is bounded, and a lowered limit applies at the next save (documented). `QUACKUI_REPORT_REVISIONS`, default 50, 1–1000, joins the API config as `reportRevisions` and `docker-compose.yml`.

**D4. Restore is a save on the server.** `POST /api/reports/:id/revisions/:revision/restore` with `{ baseRevision }`. Under the report row lock it re-checks edit, returns 409 `stale_revision` if `baseRevision` isn't current and 409 `already_current` if `:revision` is current, loads the raw stored revision (404 if gone), refuses it with 409 `unsupported_chart` if `unsupportedChart` matches a block, and with 409 `unreadable_revision` if `ReportDefinitionReadSchema` can't parse it or the parse dropped a top-level or block key (legacy `width` excepted; reading a revision answers the same 409), then runs `checkAgainstModel` with the current definition as `previous` (calculation-change and hidden-column rules apply relative to what is there now). It writes `reports` (name, description, definition, revision + 1, `updated_by`), inserts the revision, applies retention and audits `report.restore` with `{ fromRevision, revision, changes? }`. Chart write-version and write-feature checks are skipped: they stop an outdated editor from dropping settings it can't round-trip, and here nothing is round-tripped, while the replaced revision stays in history. Name clash → 409 `name_taken`.

**D5. Edit access for all revision routes; history follows the report.** Revisions are served like the current definition, which editors can already see; using `requireReport(..., "edit")` for reads too keeps one rule and matches restore. A move keeps the history like runs, so publishing a private report shares its drafts with the new folder's editors; this is documented rather than cutting history, which would lose the undo safety net on the most common move. Token scopes: `GET` routes `reports:read`, restore `reports:write`.

**D6. Revision read uses the read schema; comparison in `packages/report`.** `GET …/revisions/:n` returns `{ revision, name, description, definition, createdBy, createdAt, current }` with the definition through `ReportDefinitionReadSchema`, as `GET /api/reports/:id` does. `compareRevisions(before, after)` takes two `{ name, description, definition }` and returns `{ kind: "added" | "removed" | "changed", area, label, detail? }[]` for name, description, layout, tabs (by id), blocks (by id; label is title, else type, with tab name), filters and prompts (by id), calculations (by id), and any other top-level key ("Report settings"). Equality is a key-order-insensitive deep comparison written in the package, so it runs in the browser. The client fetches both revisions and compares; the API stays two reads and one write.

**D7. Images.** `purgeImages` also keeps images named in the report's `report_revisions`. The upload quota counts only images the current definition names or created within `IMAGE_GRACE_HOURS`, so images kept only for runs or history never block uploads; the messages keep saying unused ones go after a day. Stored bytes stay bounded by retention × per-save limits.

**D8. Web.** `ReportBottomPane` gains a `versions` tab when the user can edit, and `?pane=versions` selects it. The list shows `#n`, name when it differs from current, author, relative time and a `current` marker; choosing a past one fetches it and shows `compareRevisions(selected, current)` and Restore behind a confirm dialog. `ReportDocument` passes the pane its workspace `dirty` flag. A restore (from the pane or a command) replaces the report query, invalidates revisions and bumps a per-report restore counter in the query cache; `ReportEditing` is keyed by report id and that counter, so an open builder remounts on the restored report with fresh saved state and undo history. Remounting is safe because restore is refused while the builder is dirty. Revision queries are keyed by the current revision, so every save refreshes them.

**D9. Browser commands.** `reports.revisions` (`{ reportId }` → `{ revisions, limit }`), `reports.compareRevision` (`{ reportId, revision }` → changes) and `reports.restoreRevision` (`{ reportId, revision }`; reads the current revision itself, refuses with `unsaved_changes` when the open builder for that report is dirty, asks through decisions like the page, then reloads open views). Coverage maps them to the Versions tab operations.

## Risks / Trade-offs

- [Storage: up to 50 definitions and their images per report] → Definitions are small JSON; images are bounded by retention and per-save limits; the limit is configurable down to 1.
- [A lowered limit only applies at the next save] → Documented.
- [Moving a private report shares its history] → Documented in the README and access-control spec; editors can duplicate instead to start a clean history.
- [Old revisions may name fields now hidden from the reader] → Same exposure as the current definition; restoring them is refused by the hidden-column check.

## Migration Plan

`0022_report_revisions.sql` creates the table and backfills one row per report. Rolling back leaves the table unused; saves made meanwhile are filled in by D1/D2 at the next save, and older ones are simply absent from history.
