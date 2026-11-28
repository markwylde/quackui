# Proposal

## Why

Readers have to scan every number to find exceptions. Authors cannot highlight values that are above target, negative or in a given state.

## What Changes

- Add ordered highlight rules to table columns and crosstab measures: a condition on the cell's value, and a named style with optional icon, bold and note.
- Add colour scales for numeric table columns and crosstab measures.
- Styles come from a theme-aware set that stays readable in light and dark themes, and highlight rules never rely on colour alone.
- Rules are edited in Properties and through browser commands, and apply in Editing, Reading and run history.

Excel exports keep the highlighting; CSV stays values only. Exports land with `export-report-data`, so that part moved there (its task 8.1).

## Capabilities

### New Capabilities

- `conditional-formatting`: value-based highlighting of table and crosstab cells.

### Modified Capabilities

- `browser-commands`: commands manage formatting (introduced by `add-browser-command-api`).

## Impact

Shared report schema, report edit and validation functions, table and crosstab views, Properties pane and browser commands. Also report save validation. No query-engine, API route or database change. Existing reports are unchanged.

Apply order: eighth of nine. Depends on folders, row-level security, SSO, relative dates and `add-calculated-fields`.
