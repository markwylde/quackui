# Proposal

## Why

File › Reports can only be searched by name and filtered by model and folder (#64). As the report count grows people need a personal shortlist of the reports they use, a shared way to group reports across folders, and a way to find a report by what it says or contains rather than its exact name.

## What Changes

- **Favourites**: any user can star a report they can view. Favourites are personal: nobody else sees them. File › Reports gets a Favourites filter and a star on each row and in the preview; File › Home lists the user's favourite reports.
- **Tags**: a report has up to 10 tags (1–32 characters each, unique ignoring case). Anyone who can view a report sees its tags; changing them needs edit on the report. Tags are edited from the report's preview, don't create a revision, are copied by Duplicate, and are recorded in the audit log as `report.tags`. File › Reports gets a Tag filter listing tags on reports the user can view, and shows tags on each row.
- **Content search**: the File › Reports search matches a report's name, description, tags and contents (tab names, block titles, text block text, image alt text, column header text, prompt labels and report calculation labels). It covers only reports the user can view and shows where each result matched. The API answers `GET /api/reports?q=` with the same rules.
- Report summaries gain `tags` and `favourite`. New endpoints `PUT /api/reports/:id/tags`, `PUT` and `DELETE /api/reports/:id/favourite`.
- Browser commands: `workspace.filterList` on File › Reports takes `favourites` and `tag`; new `reports.setFavourite` and `reports.setTags` commands.

Out of scope: model field labels in content search (they would need the model and could reveal hidden columns), searching data values, tag colours or admin-managed tag vocabularies, favourites for models or sources, ordering favourites by hand, changes to the title-bar search.

## Capabilities

### Modified Capabilities

- `reports`: tags and who may change them, favourites (a viewer write), tag editing, filters, content search in File › Reports and the list API.
- `app-shell`: File › Home shows favourite reports.
- `audit-log`: tag changes are recorded edits.
- `browser-commands`: list filters and commands for favourites and tags.

## Impact

- `apps/api/migrations/0028_report_favourites_tags.sql`: `reports.tags`, `report_favourites`.
- `packages/shared`: summary fields, tag and search schemas, `report.tags` audit action.
- `packages/report`: pure `reportSearchText`/`searchReport` extraction and matching.
- `apps/api/src/reports`: list `q`, tags and favourite routes, duplicate copies tags; `apps/api/src/auth/token-scopes.ts`: new routes take `reports:write`.
- `apps/web`: File › Reports filters, star, tags, match snippets; Home favourites; browser commands.
- No new dependency.
