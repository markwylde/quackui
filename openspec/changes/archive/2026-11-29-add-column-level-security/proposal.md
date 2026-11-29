# Proposal

## Why

Row security limits which rows a user sees, but every user of a model sees every column. Salaries, emails or costs cannot be kept from some of the people who share a model. (Issue #67.)

## What Changes

- Admins **protect** columns of a source. Each group may be granted a protected column in **full** or **masked**. Users without a grant cannot use the column at all: it is **hidden** from them. Admins always have full access.
- A protection covers the physical column, so it applies to every model over the source and to every dimension, measure, aggregation, hierarchy and calculation that reads it.
- Hidden fields look like fields the model does not have, in model and source responses and in queries.
- Masked fields stay in the model and in results, but every value is empty and marked as masked. They cannot be filtered on.
- The server enforces this in queries, batches, filters, formulas, value lists, SQL preview, drill, runs, alerts, deliveries and exports.
- Runs and schedules read columns as the user they execute as. The access key covers column access, so run data is readable only with the same columns.
- Saving a model over a source with a protection whose column no longer exists is refused, so a rename cannot silently expose data.

## Out of scope

- Partial masks (last four digits, hashing), masks other than empty values, and "aggregates only" access.
- Tracing a column through DuckDB views, generated columns, other tables or other files that hold the same data.
- Rules driven by user attributes (#68).

## Capabilities

### New Capabilities

- `column-security`: protections, grants, effective column access, enforcement and administration.

### Modified Capabilities

- `row-level-security`: the access key also covers column access.
- `query-engine`: the result cache key covers the caller's column access; results mark masked columns.
- `report-delivery`: models with protected fields deliver data only to eligible accounts, as with row security.
- `data-sources`: hidden columns and statistics of protected columns are withheld.

## Impact

- New Postgres migration: protections, grants, and a policy revision per source.
- `packages/query`: `compile` takes column access as a required input.
- `packages/shared`, `apps/api` (access, query, models, sources, runs, schedules, alerts, exports, reports), `apps/web` (Column security editor, notices, masked values, browser commands), `packages/export`.
- No behaviour changes until an admin protects a column.
