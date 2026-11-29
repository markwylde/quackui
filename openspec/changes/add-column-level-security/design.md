# Design

## Context

`packages/query` `compile` is the only path to SQL and takes a required `rowFilter`. `rowAccessFor` resolves a user's row access with the pinned model version, and `accessKey` governs run data. Models are read whole by anyone with use; sources by anyone with use of a model over them.

## Goals / Non-Goals

**Goals:** enforcement that can't be forgotten; one rule for every path to a column; hidden means absent.

**Non-Goals:** see the proposal's out of scope list. Isolation from admins or people with the DuckDB files.

## Decisions

**D1. Protections belong to source columns, not models.** `column_protections(source_id, schema_name, table_name, column_name)` and `column_grants(... , group_id, level)`. Row rules name model dimensions, which don't transfer between models, so row security needs overlap acknowledgements. A column is the same column in every model over the source, so protecting it there leaves no unprotected twin. Two fields on one column can't disagree either. The cost is that one model can't show a column another hides from the same group; a per-model exception can be added later.

**D2. Hidden by default, grants only add.** A user's level on a protected column is the highest of their groups' grants: `full` > `masked` > none (hidden). Everyone may hold a grant, so "masked for all, full for HR" is two grants. Admins are `full`.

**D3. Column access is a required compiler input**, like the row filter: `{ hidden: ColumnRef[], masked: ColumnRef[] }` in the model version's aliases, canonical. `compile` resolves the spec against `visibleModel(def, access)`, which is the definition without hidden fields. So a hidden field takes the same path as an unknown id, and nothing has to remember to check. Planning keeps the full definition's joins, and row filters resolve against it: joins and row rules may use protected columns because they only connect or select rows.

`visibleModel` removes dimensions and measures on a hidden column, measures whose semi-additive `over` dimension is hidden, calculations that reference (transitively, `~aggregation` included) a removed field, hierarchy levels, and hierarchies left with fewer than two levels. References are read from the formula text, so a formula that fails to check is still covered; one that can't be tokenized counts as referencing every field. It also returns the masked field ids, computed the same way: on a masked column, over a masked dimension, or a calculation that references a masked field. Report calculations in a spec are resolved against the visible model and added to the masked set by the same rule.

**D4. Masked values are empty, and no masked column is read.** A masked dimension renders `CAST(NULL AS <kind>)`; a masked measure `max(CAST(NULL AS <kind>))` in its own pass, without its semi-additive `over`; a masked calculation is a typed NULL in the outer query. A row expression over a masked column is a typed NULL as a whole. Counts and distinct counts of a masked column are masked too. `COALESCE([Cost], 0)` over a masked cost is therefore masked rather than wrongly 0. Result columns carry `masked: true`, so tables, crosstabs, charts, print and exports show "•••" instead of a blank; charts draw nothing for a masked measure. A constant text mask was rejected: it only fits text, and drill would filter on it.

A filter (dimension, measure or report calculation) on a masked field is refused with 403 `column_masked`, after validation, like `row_security_unreachable`: filtering on a constant would silently return nothing. It fails only its own query of a batch. Sorting and partitioning by a masked field are allowed and have no effect on what is revealed.

**D5. Access resolves with the row access, in the same statement**, so one request never mixes two policies. `RowAccess` gains `columns` (aliases of the version) and `columnRestricted`. `Loaded.definition` becomes the visible model and `Loaded.full` the whole one, so runs, exports and alerts, which read `loaded.definition`, see only visible fields. `model_needs_review` details keep only problems of the visible model.

**D6. Access key.** With every source any version of the model was ever bound to at revision 0, the key is today's. Otherwise it is a hash of that key, the sources' `column_policy_revision`s and the user's non-full columns on them. All versions' sources are used, so a run over a source the model has since dropped is still covered. Every change of protections or grants (group deletion included) bumps the revision, so, as with row security, history made before a change is for admins only afterwards.

A row rule may select rows by a column the user doesn't have in full. Its predicate runs unchanged, but in the parameters shown with results, previews and runs its values are replaced by "•••".

**D7. Stale protections fail closed.** A protection whose column is missing from its source's catalog refuses model create and save with 409 `column_protection_conflict`, naming columns, until an admin removes it. A changed catalog blocks queries until a new version is saved, and before a rescan a model can only name the columns it was saved with, so queries need no further check. A renamed column is moved by protecting the new name and then removing the old. While a source has a stale protection, all its statistics and row counts are withheld from non-admins. Model create and save and policy writes take the row security lock, so they can't race.

**D8. Model and source responses** for non-admins: definitions are the visible model (also for old versions, by that version's bindings), `review` is dropped when any column of the model's sources is not full for the caller, and problems are those of the visible model. Model detail carries `columnScope: { masked: [fieldIds] }` when a field is hidden or masked. Joins stay: queries can't be built without them, so the names of join key columns are the one exception to hidden names. A withheld run returns no label snapshot, since it names every field the owner could see. Source detail drops hidden columns, keys naming them at either end, and statistics and dependencies of columns that aren't full.

**D9. Reports.** A report definition is authored text and is returned whole, so its ids, titles and typed filter values may name hidden fields. Saving validates against the whole model, so an editor can save a report that already uses a field hidden from them, but a definition that references a hidden field the stored one doesn't use is refused with the same `unknown_field` problem as an unknown one (exports of unsaved drafts too). Duplicating copies the stored definition. A report filter or prompt on a hidden or masked field makes every block it applies to say so. An alert is checked against the model visible to the saver, and its measure must not be masked. At run time an alert on a masked measure is `not_evaluated` with reason `masked`, whoever last saved the schedule.

**D12. Deliveries.** `authorizeAttempt` treats a model as restricted when row security is on or when a dimension or measure of any version reads a protected column, so outside addresses, Slack and webhooks get links only, and alerts reach eligible accounts only. Schedules and runs report the same flag.

**D10. API.** `GET`/`PUT /api/sources/:id/column-security` and `GET /api/sources/:id/column-security/preview?userId=` for admins (`admin:read`/`admin:write` for tokens). `PUT` sends one column: `{ schema, table, column, grants: [{groupId, level}] | null }`; `null` removes the protection. An optional `expectedRevision` is compared with the policy revision under the lock: 409 `stale_revision` when it has changed. The response lists protections, grants, whether the column exists, and the models that read the table. Writes take the row security lock, bump the revision and, when they change something, record a `source.column_security` audit entry with the column and its grants before and after.

**D11. UI.** Column security in the model's ribbon (and browser commands) lists columns of the model's tables with the fields they back, grants per group, a warning when a protected column is joined to an unprotected one, and Preview as user. Report, run and model screens show a notice when the caller's columns are limited.

## Risks / Trade-offs

- [A view, generated column or copy exposes a protected column] → Documented limit, stated in the editor.
- [A join partner holds the same values] → The editor warns.
- [Report text, filter values or prompt answers mention hidden data] → Authored text, as with row security.
- [Protecting a column used by a report filter makes its blocks fail] → Intended; the block says why.
- [Policy changes hide run history from non-admins] → Fail-closed, as row security; the editor says so.

## Migration Plan

Additive migration. Nothing is protected until an admin protects it. Rolling back the application would expose protected data, so before one, stop the API (runs and deliveries included), remove model use grants of restricted groups and delete run history of affected models.
