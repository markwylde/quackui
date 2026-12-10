# Design: models and reports as code

## Context

Models live in `models` + `model_versions` + `model_version_sources` (alias → source id). Model definitions refer to tables by alias, so they are portable once the aliases are re-bound. Reports live in `reports` (unique on folder, model, name; all `citext`) with a JSON definition that refers to other rows by id in two places: `drillThrough.report` and image blocks' `imageId`. Tags are a separate column changed through `PUT /api/reports/:id/tags`, which doesn't bump the revision and records `report.tags`. Folders are a tree; shared folders have no `root_owner_id`. Sources are `(location, relative_path)`: a data source's `relative_path` is its path under the data directory, an upload's is `<uuid>/<file name>`, a Postgres source's is its name (unique ignoring case); credentials are in another table.

Saving a model (`PUT /api/models/:id`) and a report (`PUT /api/reports/:id`) each run a long list of checks in a transaction: ready sources and catalog validation, alias stability, published-id/source stability, write features, row security rules and overlaps (under the global `LOCKS.rowSecurity` advisory lock), column protections, chart write version, model-field validation, revisions and audit entries. Folder creation takes the global `LOCKS.folders` lock. Import must not grow a second, weaker copy of those rules.

## Goals / Non-Goals

**Goals:** a deterministic text bundle that diffs well in Git; preview that changes nothing; per-environment source and folder maps; atomic apply that reuses the normal save rules; usable from CI with an API token; a small admin page.

**Non-Goals:** exporting permissions, grants, row/column security, user attributes, schedules, share links, favourites, aggregate tables or images; deleting items absent from a bundle (no prune); a CLI binary (CI uses `curl` with a token); YAML or multi-file layouts; private (My reports) reports; browser commands for this page (it is an admin bulk tool; the workspace command guard must still treat the page as admin-only).

## Decisions

### D1. One JSON file, canonical serialisation

One JSON document: no new dependency in the API or browser, and with a canonical writer it diffs line by line. A single file is simplest to upload, download and post from CI; Git still shows per-item diffs because every item has a stable place.

```json
{
  "format": "quackui.definitions/v1",
  "models": [{
    "definition": { "dimensions": [], "hierarchies": [], "joins": [], "measures": [], "tables": [] },
    "description": null,
    "name": "Sales",
    "sources": [{ "alias": "sales", "source": "data:sales.duckdb" }]
  }],
  "reports": [{
    "definition": { "...": "report definition, references rewritten (D3)" },
    "description": null, "folder": ["Shared", "Finance"], "model": "Sales",
    "name": "Monthly", "tags": ["finance"]
  }],
  "sources": [{ "key": "data:sales.duckdb", "kind": "data", "path": "sales.duckdb" }]
}
```

`canonicalJson`: object keys sorted by code point at every depth; arrays keep their order (tabs, blocks, columns are ordered) except the top-level lists and model bindings, which the exporter sorts (sources by key; models by name; reports by folder path, model, name; bindings by alias). Name comparison is code point on the lower-cased string, then code point on the original, never `localeCompare`. Two-space indent, `\n`, trailing newline; `undefined` dropped. Values are normalised before comparing or writing: `description` is `null` when absent or empty, optional arrays like `calculations` are written only when non-empty.

Model definitions are exported as stored, including item `inference` markers (unreviewed unsure items block a save, so they must travel). The inference *review* state (fingerprinted inventories) is environment-specific and is not exported. A report definition is read through `ReportDefinitionReadSchema` (defaults filled), so stored and re-imported definitions compare equal; a report whose stored definition reads as an unsupported chart makes the export answer 409 naming it.

### D2. Source keys

Key = `<kind>:<name>` where name is the data path (`data:finance/sales.duckdb`), the upload's file name (`uploads:q3.csv`, never `relative_path`, which holds the upload's uuid) or the Postgres name (`postgres:warehouse`). If two distinct sources in one export would get the same key, later ones (in the order sources are first met while walking models sorted by name, then aliases) get `#2`, `#3`. The `sources` list carries `kind` and `path`; `key` is an opaque unique label within the bundle.

Default binding on import, when the request's `sourceMap` (`{ [key]: sourceId }`) has no entry: data → same `relative_path` exactly; postgres → same name ignoring case; uploads → the only upload whose file name matches exactly (none or several → unbound). Export reads only `location`, `relative_path` and `name` from source rows.

### D3. References rewritten at the edge

- `drillThrough: { report: <uuid> }` → `{ report: { folder: [...], model: "...", name: "..." } }` when the target is a shared report; a missing or private target drops the `drillThrough` key. Unselected shared targets are exported as references, not pulled in. On import the reference's folder goes through the folder map, then resolves among bundled reports first, then target reports (all ignoring case). Because a drill-through may point at a report the same import creates, apply allocates ids for new reports up front (`crypto.randomUUID()`) and inserts with them; the preallocated id is also passed as the report's own id to the self-drill-through check.
- Image blocks: the bundle schema for an image block is strict and has no `imageId`. On import an image block whose block `id` matches an image block in the target report keeps the target's `imageId`; any other gets `null` and a warning.

The bundle schemas (`packages/shared/src/definitions.ts`) wrap the real report definition schema with these two fields replaced; after references are resolved the result is validated by the normal save path.

### D4. Factor the save paths, don't fork them

Move the transaction bodies of model create/update and report create/update into exported functions, next to the helpers they use in each module's `routes.ts`, that the routes and import share. Import marks their audit entries as imported by wrapping `ctx.audit` so the functions need no flag:

- models: `createModelTx(tx, ctx, body)` / `updateModelTx(tx, ctx, id, body)`. They no longer take `lockRowSecurity` themselves; callers take it first.
- reports: `createReportTx(tx, ctx, input)` with `input.id` (preallocated) / `updateReportTx(tx, ctx, id, input)` with `input.keepCharts` (skip `withChartDefaults`; the chart write version check is satisfied because the server is the writer). Tags are set by a shared `setTagsTx` used by the tags route and import.

Import builds the bodies a client would (`writeFeatures` = all server features, `expectedVersion`/`revision` = values read at plan time, no `confirmRowRules`/`acknowledgeOverlap`) and calls these functions.

### D5. Lock order

Apply and preview take, in order: `LOCKS.folders`, `LOCKS.rowSecurity`, then row locks (`models` and `reports` matched by the plan `FOR UPDATE`, sources `FOR SHARE`), then compute the plan. This is the order the normal routes use (advisory first, rows second), so there is no AB-BA deadlock with a concurrent model save.

### D6. Preview = apply rolled back

Preview runs the same code as apply in a transaction and rolls it back. Each item runs in a savepoint: any `HttpError` (with or without `problems`: `invalid_model`, `source_conflict`, `column_protection_conflict`, `row_rule_conflict`, `row_security_overlap`, `name_taken`, ...) is turned into problems on that item, its savepoint rolled back, and the next item continues. Row-security confirmation errors get the message "Make this change in QuackUI first". Reports whose bundled model failed get "Its model has problems" without being checked. Audit rows written inside the rolled-back transaction vanish with it. Apply runs the same loop without savepoints and aborts on the first error (a plan with no problems should not fail; if it does, nothing is saved).

Preview holds the global locks while it runs. Limits (200 models, 2,000 reports) keep that bounded; it is admin-only.

### D7. Unchanged detection

An item is `unchanged` when its normalised canonical form equals the target's after mapping and resolving to ids: models compare description, bindings (alias → source id) and definition (name compared ignoring case is the match key; a case-only rename is an update); reports compare name, description, tags, folder id, model id and the definition with references resolved and image ids carried over. Unchanged items are not saved.

### D8. Plan id

The plan id is SHA-256 over the canonical JSON of: the bundle text's hash, the effective maps, and the computed plan (every item's action, target id, problems and warnings, folders to create, source bindings) plus, for each matched or referenced target item, its id and current version or revision and tags, and each bound source's fingerprint and status. Apply recomputes it under the D5 locks and answers 409 `plan_changed` on any difference. Because problems are part of it, a plan previewed with problems can't be applied after an outside fix without a fresh preview.

### D9. Endpoints

All admin, all via `handler()`, wired in `apps/api/src/app.ts`, listed in `TOKEN_ROUTES`:

- `POST /api/definitions/export` body `{ all: true } | { models?: uuid[], reports?: uuid[] }` (at least one id) → bundle text, `Content-Type: application/json`, `Content-Disposition: attachment; filename="quackui-definitions.json"`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Unknown id 404, private report 400. Scope `admin:read`. Audit `definitions.export` `{ models, reports }` written before the response.
- `POST /api/definitions/import/preview` body `{ bundle: string, sourceMap?: Record<string, uuid>, folderMap?: { from: string[], to: string[] }[] }` → plan. The bundle travels as a string so JSON syntax errors come back with a position. Bundle text ≤ 16 MB; request `maxBodyBytes` 40 MB (escaping can roughly double it). Folder map entries need non-empty `from` and `to`; two `from` equal ignoring case → 400. Scope `admin:read`.
- `POST /api/definitions/import` same body + `planId` → `{ items: [{ kind, name, action, id }], counts: { created, updated, unchanged, foldersCreated } }`. Scope `admin:write`.

Plan: `{ planId, sources: [{ key, kind, path, sourceId, sourceName, matchedBy: "map" | "default" | null }], folders: [{ path, exists }], items: [{ kind: "model" | "report", name, model?, folder?, action, targetId, problems: Problem[], warnings: string[] }], problems: Problem[] }`. Top-level `problems` hold bundle-wide ones (unbound or unready source keys, duplicates). `hasProblems` = any top-level or item problem.

The web server's proxy gives `/api/definitions/*` the long route timeout used for exports, and the API's `idleTimeout` covers it.

### D10. Pure helpers

`packages/report/src/definitions.ts` (pure, used by api and tests; web only needs shared types): `canonicalJson`, sort comparators, `sourceKeyOf`, `applyFolderMap`, `exportReportDefinition` (ids → refs), `importReportDefinition` (refs → ids, image carry-over) and `normaliseModel`/`normaliseReport` for comparison.

### D11. Web page

`apps/web/src/file/DefinitionsPage.tsx`, File page `definitions` at `/admin/definitions`, admin-only in `FILE_MIN_ROLE`, the File menu, and the browser `workspace.openFile` admin guard. Audit labels for `definitions.export`, `definitions.import` and the `imported` detail.

- **Export**: models (from `GET /api/models`) and shared reports (from `GET /api/reports` joined with `GET /api/folders` to drop private folders and show full paths), each with checkboxes and "Select all"; Download posts the selection and saves the blob.
- **Import**: file picker (text read in the browser), a source table (key → select of target sources, default from the plan), folder map rows edited as `/`-separated text (leading/trailing `/` trimmed; names containing `/` need the API), Preview, the items table with action badges, problems and warnings, and Import (enabled only for the current preview and no problems; any edit clears the preview). 409 `plan_changed` shows "Changed since preview — preview again". Success shows counts and invalidates model, report, folder and audit queries.

## Risks / Trade-offs

- [Factoring two large handlers can regress normal saves] → move code without changing behaviour; existing route tests stay green; import tests hit the same guards.
- [Preview holds global advisory locks] → bounded by limits, admin-only, short; documented.
- [Rebinding an existing model's alias to a different source trips `published_id_source_changed`] → intended (same rule as a save); the problem is shown on the model.
- [Images aren't portable] → explicit warning; picture kept on update by block id.
- [New models and top-level folders get no grants] → plan warning for new models; admins grant access afterwards.

## Migration Plan

No migration. Rollback is reverting the code; nothing new is stored.

## Open Questions

None blocking.
