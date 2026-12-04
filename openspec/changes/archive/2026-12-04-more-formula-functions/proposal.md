# Proposal

## Why

The formula language can read a date's parts and slice text by position, but it can't move a date to the start of its period, shift a date by an interval, give a weekday or ISO week, or replace text (issue #49). Authors fall back to awkward `substring`/`days_between` workarounds or can't express the calculation at all.

## What Changes

- `date_trunc(unit, date)`: the first day of the date's `"week"` (ISO, Monday), `"month"`, `"quarter"` or `"year"`.
- `date_add(date, count, unit)`: the date moved by a whole number of `"day"`, `"week"`, `"month"`, `"quarter"` or `"year"` units; month arithmetic clamps to the month's last day.
- `weekday(date)` (1 = Monday … 7 = Sunday), `iso_week(date)` (1–53) and `iso_year(date)`, the year an ISO week belongs to, so weeks can be grouped across a year boundary.
- `replace(text, find, with)`, `left(text, count)` and `right(text, count)`.
- Units are text literals checked when the formula is saved; literal counts that can't work are rejected with their position. Empty values follow the existing rules.
- The calculation editor's function list and the browser-command report help list the new functions.

Not changed: existing functions, types, limits and the "formulas are never SQL" guarantee.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `calculated-fields`: the formula language gains date truncation and intervals, weekday and ISO week, and text replace, left and right.

## Impact

- `packages/formula`: type checking and argument rules for the new functions.
- `packages/query`: DuckDB SQL for the new functions.
- `apps/web`: report help text (the editor's function list comes from the formula package).
- No API, schema or migration changes; saved formulas keep working.
