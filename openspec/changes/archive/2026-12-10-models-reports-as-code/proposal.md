# Proposal: models and reports as code

## Why

Models and reports exist only as rows in one QuackUI database. Teams can't review a change to them in a pull request, keep their history in Git, or promote a tested model and its reports from staging to production without rebuilding them by hand (issue #69).

## What Changes

- **Export** chosen models and shared reports as a single deterministic JSON document, the *definitions bundle* (`quackui.definitions/v1`). The same input always gives byte-identical output (fixed key order, sorted collections, no timestamps, ids or revision numbers), so a Git diff shows only real changes.
- Within a bundle, things refer to each other by stable names, not database ids: a report names its model and its folder path, a drill-through names its target report by folder path and name, a model binds each source alias to a *source key*.
- **No secrets and no environment state**: sources are listed by kind, location and path only (never Postgres connection details, credentials or file contents). Permissions, row and column security, schedules, share links, favourites and report images are not exported.
- **Validate and preview** an import without changing anything: the bundle is parsed, every model and report is checked with the same rules as a normal save, and the result is a plan listing each item as create, update or unchanged, with problems and warnings.
- **Map per environment** at import time: a *source map* binds each source key to a source in the target (defaulting to the source with the same kind and path), and a *folder map* rewrites folder path prefixes (for example `/Shared/Finance` → `/Shared/Finance (staging)`).
- **Apply** an import atomically: all items or none. The apply names the plan it was previewed with, and is refused if the target changed in between. Missing folders are created. Every created or updated item is recorded in the audit log and keeps a model version or report revision as a normal save does. Nothing that is absent from the bundle is deleted.
- New admin-only endpoints (`/api/definitions/export`, `/api/definitions/import/preview`, `/api/definitions/import`), callable with API tokens so CI can export and promote.
- A new **Definitions** page in the File menu (admins, `/admin/definitions`) to pick what to export and download it, and to upload a bundle, set the source and folder maps, preview the plan and apply it.

## Capabilities

### New Capabilities

- `definitions-as-code`: exporting models and reports as a stable text bundle, and validating, previewing, mapping and applying such a bundle in another environment.

### Modified Capabilities

- `app-shell`: the File menu gains Definitions for admins (`/admin/definitions`).
- `audit-log`: definitions exports and imports are recorded.

Normal model and report saves are unchanged; import reuses their rules.

## Impact

- `packages/shared`: bundle, export request, import request and plan schemas.
- `packages/report`: pure helpers for canonical serialisation, source keys, folder mapping and reference rewriting, with unit tests.
- `apps/api`: a `definitions` module with the three routes; the model and report save paths are factored so import can call them inside one transaction; token route table and audit actions.
- `apps/web`: a Definitions File page and route, audit labels; `apps/web/server.ts` long timeout for the new routes.
- No database migration.
