# Proposal

## Why

Every signed-in user can open every report, query every model and read every run, and any editor can delete any report. Teams cannot keep private work or separate content in QuackUI.

## What Changes

- Add **groups**, managed by admins, including a built-in **Everyone** group.
- Add nested **folders** with inherited **view** and **edit** grants to groups. Every report lives in one folder.
- Give every user a private **My reports** folder, visible to them and to admins.
- Add a **use** grant on models. Viewing a report needs folder view and model use. Editing needs the editor role, folder edit and model use.
- Keep global roles as the ceiling. Admins have full access, including private reports.
- Answer 404 for anything the caller cannot see: reports, models, sources, runs, schedules and queries.
- Give each schedule an **owner**, its last saver, who must be able to edit the report's schedules when it fires and when the run executes. Otherwise the run fails with `owner_unavailable`.
- **BREAKING**: report names become unique per folder and model, not globally. A report created without a folder goes to the creator's My reports. New models are usable only by admins until granted. Users see only sources behind models they can use.
- Upgrades keep today's report and model access: existing reports move to a **Shared** folder that Everyone can edit, and Everyone can use existing models.

## Apply order

The nine feature changes are applied in this order, and each depends on all earlier ones: 1 `add-folders-and-permissions`, 2 `add-row-level-security`, 3 `add-oidc-sso`, 4 `export-report-data`, 5 `add-scheduled-delivery-and-alerts`, 6 `add-relative-date-filters`, 7 `add-calculated-fields`, 8 `add-conditional-formatting`, 9 `add-report-tabs-and-content`. A later change owns its integration with earlier ones.

This change is number 1.

## Capabilities

### New Capabilities

- `access-control`: groups, folders, grants, private folders, model use, enforcement rules, schedule ownership, upgrade behaviour and administration screens.

### Modified Capabilities

- `reports`: report storage, report access and the Reports screens follow folders.
- `semantic-models`: listing and reading models needs model use.
- `query-engine`: querying a model needs model use.
- `report-runs`: starting, cancelling, scheduling and listing runs follow report access.
- `data-sources`: browsing a source needs use of a model built on it.
- `app-shell`: admins get a Groups page.

## Impact

- New Postgres migration (next free number): groups, members, folders, grants, `reports.folder_id`, schedule owner, run principal (`run_as`), report names unique per folder and model.
- `apps/api`: one authorization module used by report, model, query, source, run and schedule routes and by the run and schedule workers.
- `packages/shared`: group, folder, grant and effective-permission contracts.
- `apps/web`: folder tree in File › Reports, folder choice and move dialogs, Groups page, grant editors, browser commands.
- This change owns `report_schedules.owner_id` and `report_runs.run_as`. Later changes use them and the same access checks.
