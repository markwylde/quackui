# Proposal

## Why

Report authors can only use columns as the model exposes them. Common business values, such as margin %, revenue per customer or a price band, need a change to the source database today.

## What Changes

- Add a small, typed formula language over model fields. Formulas are parsed and checked, and are never treated as SQL.
- Admins define **model calculations**, saved with the model version. Report editors define **report calculations**, saved with one report.
- A calculation is either a row-level **dimension** (for example a price band, or quantity × price on each row) or a **measure** computed from aggregates (for example margin ÷ revenue).
- The query engine compiles calculations itself, so per-fact aggregation, semi-additive measures, totals and filters keep their rules, and any restriction applied to a query's source rows also applies to every calculation.
- Add a formula editor with field insertion, live problems and a result type, plus matching browser commands.

Calculations also work in value pickers, schedules and runs. Exports, deliveries and alerts are not built yet, so `export-report-data` and `add-scheduled-delivery-and-alerts` carry the calculation requirements for them.

## Capabilities

### New Capabilities

- `calculated-fields`: the formula language, its types, empty-value handling, references and limits.

### Modified Capabilities

- `query-engine`: queries use model and report calculations.
- `semantic-models`: models store, validate and version calculations.
- `reports`: editors manage and use report calculations.
- `browser-commands`: commands manage calculations (the capability introduced by `add-browser-command-api`).

## Impact

Apply order: seventh of nine. Depends on all earlier ones: folders, row-level security, SSO, export, delivery and `add-relative-date-filters`.

A new parser and type checker in a pure package; `packages/shared` contracts; query planning and SQL rendering (engine version bump); model and report validation, re-inference and merge; model and report editors. No database migration. Saved models and reports stay valid.
