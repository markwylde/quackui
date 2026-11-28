# Proposal

## Why

Readers have to scan every number to find exceptions. Authors cannot highlight values that are above target, negative or in a given state.

## What Changes

- Add ordered highlight rules to table columns and crosstab measures: a condition on the cell's value, and a named style with optional icon, bold and note.
- Add colour scales for numeric table columns and crosstab measures.
- Styles come from a theme-aware set that stays readable in light and dark themes, and highlight rules never rely on colour alone.
- Rules are edited in Properties and through browser commands, and apply in Editing, Reading and run history.

Excel exports keep the highlighting; CSV stays values only.

## Capabilities

### New Capabilities

- `conditional-formatting`: value-based highlighting of table and crosstab cells.

### Modified Capabilities

- `report-export` (introduced by `export-report-data`): highlighting in XLSX, PDF and Print.
- `browser-commands`: commands manage formatting (introduced by `add-browser-command-api`).

## Impact

Shared report schema, report edit and validation functions, table and crosstab views, Properties pane and browser commands. Also report save validation and the XLSX export builder. No query-engine, API route or database change. Existing reports are unchanged.

Apply order: eighth of nine. Depends on all earlier ones: folders, row-level security, SSO, export, delivery, relative dates and `add-calculated-fields`.
