# Design

## Context

Routes are guarded only by role, through `handler({ access })` in `apps/api/src/http.ts`. `reports.name` is globally unique (`0005_reports.sql`). `QueryService.run` loads a model by id and serves cached results without knowing the caller. The run and schedule workers (`apps/api/src/runs`) act with no user context. Source routes return catalogs and column statistics to any user.

## Goals / Non-Goals

**Goals:**
- One place that answers "what can this user do with this item", used by routes and workers.
- Filtering in SQL, so lists and pagination never load hidden rows.

**Non-Goals:**
- Grants to individual users, deny rules, or breaking inheritance.
- Sharing links, anonymous access, per-block permissions.
- Deleting users, or an audit log.
- Row-level security (`add-row-level-security`).

## Decisions

**D1. Tables (next free migration).** `groups(id, name citext unique, builtin)`; `group_members(group_id, user_id)`; `folders(id, parent_id, root_owner_id, name citext)`; `folder_grants(folder_id, group_id, level)`; `model_grants(model_id, group_id)`; `reports.folder_id NOT NULL`; `report_schedules.owner_id`; `report_runs.run_as` (user id, set when the run is queued, backfilled from `requested_by`, or for scheduled runs without one from the schedule's owner). Both columns belong to this change; later changes use them and add none of their own. A personal tree is marked by `root_owner_id`, copied to its descendants. Everyone is one `builtin` row with no member rows; queries treat it as matching every user. Materialising its membership was rejected because it can drift on user creation.

**D2. Additive inheritance, computed per request.** A recursive CTE over `folders` yields the caller's visible folder ids and levels. Folder counts are expected to be small, so there is no closure table or cache, and revocation is immediate. Deny rules and inheritance breaks were rejected as hard to explain.

**D3. One authorization module** (`apps/api/src/access/`). It returns SQL fragments for lists and `requireFolder`, `requireReport(user, id, "view" | "edit")`, `requireModel` and `requireSource`. These throw the same 404 as a missing id, or 403 for visible but insufficient. `handler({ access })` keeps its role gate, which runs before the route body: a caller without the role gets 403 for any id, so it reveals nothing and no route needs its role lowered. Visibility checks apply after it. `QueryService` entry points take the acting user and check before loading or reading the cache, so a new route cannot skip the check. The cache key is unchanged because results do not yet depend on the caller.

**D4. Report names unique per folder and model**; sibling folder names are unique per parent, top-level shared folders are siblings, and each user has one personal root. Global uniqueness would leak private names through `name_taken`, and so would plain per-folder uniqueness: a folder can hold reports on a model the caller may not use. Duplicate's "(copy N)" search is scoped to the target folder and the report's model.

**D5. Folder moves and grants are admin actions; report moves are not.** Moving a folder changes the audience of a whole subtree. Editors moving single reports between folders they edit is ordinary publishing. Inside a private tree, its owner may also move subfolders, since nobody else's audience changes.

**D6. Personal roots are created lazily** on first need and backfilled by the migration, so every user creation path, including later ones such as SSO, works unchanged.

**D7. Workers act as `run_as`.** `fire`, inside its existing locked transaction, sets `run_as` to the schedule's `owner_id` and applies one predicate, `canEditSchedules(user, report)` (active, editor role, folder edit, model use). `execute` applies the same predicate to `run_as` for scheduled runs, and view plus model use for manual runs, before `queries.load`. A scheduled refusal records `failed` / `owner_unavailable` at either point; `skipped` stays reserved for turns that overlap a running one. Failed was chosen over skipped so a broken schedule shows as a failure and later failure notices can fire. Access is not re-checked between the queries of a running run. A feature that sends run output elsewhere must check access at send time.

**D8. API.** `/api/folders` CRUD, `PUT /api/folders/:id/grants`, `PUT /api/models/:id/grants`, `/api/groups` with members, `POST /api/reports/:id/move`, and optional `folderId` on create and duplicate. Duplicate takes no body today, and `handler()` rejects an empty body when a body schema is set, so duplicate must accept an empty body as `{}`. The 10-level depth cap bounds the recursive CTE. Report and folder responses carry the caller's effective permission so the UI does not recompute it. A move does not change the report definition's revision.

## Risks / Trade-offs

- [A route is missed] → A table-driven API test calls every route as a user without grants and fails for any registered route that has no entry.
- [Schedules last saved by someone now without edit rights start failing after upgrade] → The Schedules tab flags them and the README upgrade note says to re-save them.
- [Admins forget to grant a new model] → The model document says "Only admins can use this model" and offers Permissions.
- [Folder edit lets an editor widen a private report's audience] → The audience still needs model use; the move dialog names the target folder.
- [An older client creates reports without a folder and they become private] → Marked breaking; browser command help describes `folderId`.

## Migration Plan

The migration creates the tables, Everyone and Shared (Everyone: edit), moves reports, grants existing models, creates personal roots, backfills schedule owners and run principals, then swaps the unique index. It is forward-only: back up Postgres first, and roll back by restoring that backup.
