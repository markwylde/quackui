# Proposal

## Why

Anyone who may use a model sees all of its data. Teams sharing one model, such as regional sales teams, need each to see only its own rows.

## What Changes

- Admins turn on **row security** per model and give groups **row rules**: allowed values of model dimensions. A group may instead be **unrestricted**.
- A user's rows are the union of their groups' rules. With row security on, a user with no applicable rule sees no rows. Admins see everything.
- The query engine applies rules on the server to every path: queries, batches, value pickers, drill, SQL preview, runs, exports and browser commands.
- A query that cannot apply the rules is refused, never answered unfiltered. Admins may mark non-fact tables as open reference data.
- Manual runs use the starter's rows and scheduled runs the schedule owner's.
- A run's data (results, errors, SQL, row counts, log) is visible only to users who can view the report and use the model, and who are admins or hold the same current **access key** as the run. The key covers the row filter, the policy revision and the model's joins and bindings. Others see status and basic run facts only.
- Securing a model does not protect the same tables read through another model, so QuackUI refuses to secure, grant or save overlapping models until an admin acknowledges the listed overlap.
- Non-admins no longer see row counts or column statistics for any table used by a row-secured model.

## Apply order

The nine feature changes are applied in this order, and each depends on all earlier ones: 1 `add-folders-and-permissions`, 2 `add-row-level-security`, 3 `add-oidc-sso`, 4 `export-report-data`, 5 `add-scheduled-delivery-and-alerts`, 6 `add-relative-date-filters`, 7 `add-calculated-fields`, 8 `add-conditional-formatting`, 9 `add-report-tabs-and-content`. A later change owns its integration with earlier ones.

This change is number 2. It uses the groups, model use, schedule ownership and `report_runs.run_as` of change 1.

## Capabilities

### New Capabilities

- `row-level-security`: rule management, effective row filters, enforcement guarantees and visibility of run results.

### Modified Capabilities

- `query-engine`: the cache key and SQL preview include the caller's row filter.
- `data-sources`: data statistics of secured tables are withheld from non-admins.
- `report-runs`: the run list and preview withhold run data from users without access to it.

## Impact

- New Postgres migration (next free number): row security settings, rules, overlap acknowledgements, and the access key recorded on runs.
- `packages/query`: planning and SQL generation take a row filter.
- `apps/api`: `QueryService`, run execution, run detail and results, model save and source routes.
- `apps/web`: row security editor on the model; notices for empty, refused and withheld results.
- Provides one row access function and one run data check, which export, delivery, alerts and later features use.
- Once row security has been changed on a model, data of runs recorded before the latest change is visible only to admins, even if security is later turned off.
