# Design

## Context

Formulas are parsed and type checked in `packages/formula` (`check.ts`: a function allow-list, arity and type rules, literal argument checks like `round` digits and `substring` start), then rendered to parameterised DuckDB SQL in `packages/query/src/sql.ts` (`exprSql`, plus `FN_KIND` for result kinds). The editor's function list is `FUNCTION_NAMES` from the formula package; browser-command help lists functions in `apps/web/src/browser/report-help.ts`.

## Goals / Non-Goals

**Goals:** add the functions in the spec with the same safety properties as the existing ones (allow-listed names, typed arguments, literals as parameters, empty-in/empty-out).

**Non-Goals:** time-of-day units (formulas have no timestamp type), configurable week start, regular expressions, locale-specific weekday names.

## Decisions

- **Units are lowercase text literals checked at save time**, not expressions. A unit picks the SQL shape (`date_trunc('week', …)` vs interval functions), so it must be known when compiling; a literal also gives a positioned error for typos. The renderer reads the unit from the expression tree and maps it to a fixed SQL keyword from an allow-list; the unit argument is never rendered (`exprSql` renders arguments up front today, so the new cases render only the non-unit arguments, keeping the parameter list exact). Alternative: separate functions (`start_of_month`, `add_months`…) — rejected as eleven names for two ideas.
- **`date_trunc` argument order `(unit, date)`** matches SQL and most BI tools users know; **`date_add(date, count, unit)`** reads as a sentence ("date plus 3 months"). Both are named after the common SQL spelling.
- **Interval arithmetic**: days and weeks as `date + INTEGER` (stays a DATE); months, quarters (3 months) and years with `to_months`/`to_years`, cast back to `DATE` because date + interval is a TIMESTAMP. DuckDB clamps month arithmetic to the month end, which is the specified behaviour.
- **Count guard**: render `count` as `CASE WHEN c = floor(c) AND abs(c) <= 100000 THEN CAST(c AS INTEGER) END`, so a fractional or huge runtime count gives an empty value instead of a range error that would fail the whole query. 100,000 years from any real date stays inside DuckDB's TIMESTAMP range (about year 294,000). Literal counts are checked in the formula checker, like `substring`.
- **Text counts are clamped before casting**: `left`/`right`/`substring` counts render as `CASE WHEN c >= 0 AND c = floor(c) THEN CAST(least(c, 2147483647) AS BIGINT) END` (start ≥ 1 for `substring`), so a huge count means "the rest of the text" instead of a cast overflow. This also fixes the same overflow in today's `substring`.
- **Result kinds**: `FN_KIND` lists every new function (`date_trunc`/`date_add` → date, the date parts → number, the text functions → text), since `exprKind` otherwise falls back to the first argument's kind, which is the text unit for `date_trunc`. `date_trunc` is cast to `DATE` as some DuckDB versions return a timestamp.
- **`weekday` = DuckDB `isodow`, `iso_week` = `week`, `iso_year` = `isoyear`**, cast to DOUBLE like the other date parts.
- **`left`/`right` via DuckDB `left`/`right`** behind the same whole-number guard as `substring`. **`replace`** maps to DuckDB `replace`, wrapped so an empty `find` returns the text unchanged regardless of engine behaviour.

## Risks / Trade-offs

- [DuckDB's `left`/`right` treat a negative count Python-style (`left('abc', -1)` = `'ab'`)] → the guard turns a negative count into an empty value before DuckDB sees it; tested.
- [Count limit of 100,000 days is about 274 years] → generous for reporting; the limit is one number shared by all units, kept simple.
- [New names could clash with a future field label] → references are bracketed, so function names never collide with fields.
