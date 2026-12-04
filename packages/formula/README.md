# @quackui/formula

The formula language for calculated fields: tokenizer, recursive-descent parser, printer,
id/label conversion, type checking and expansion. Pure and browser-safe; it never produces SQL
(the query engine renders expanded expressions itself).

```ts
const env = modelEnv(definition, { columnKind, extra: reportCalculations });
const checked = new Analyzer(env).calculation("rc:margin");
// → { ok: true, analysis: { role, kind, expr, ops, depth, tables, base, leaves } }
//   | { ok: false, error: { code, message, start, end } }
```

## Language

- Literals: numbers, `"text"` (`"` doubled inside), `true`, `false`, `null`, `date("YYYY-MM-DD")`.
- References: `[<fieldId>]`, with `]` doubled inside; `[<measureId>~<aggregation>]` for another
  aggregation. Editors show `[Label]` (or `[Table › Label]` when labels clash) and convert with
  `toLabels` / `toIds`.
- `+ - * /`, `= != <> < <= > >=`, `and`, `or`, `not`, parentheses.
- `if`, `coalesce`, `nullif`, `is_null`, `abs`, `round`, `floor`, `ceil`, `concat`, `upper`,
  `lower`, `trim`, `length`, `substring`, `contains`, `replace`, `left`, `right`, `year`,
  `quarter`, `month`, `day`, `days_between`, `date_trunc(unit, date)`,
  `date_add(date, count, unit)`, `weekday` (1 = Monday), `iso_week`, `iso_year`;
  `row([measure])` in dimensions; `sum`, `avg`, `min`, `max`, `count`,
  `count_distinct` over one dimension (or dimension calculation) in measures.

Units are lowercase text literals: `"week"`, `"month"`, `"quarter"`, `"year"` for
`date_trunc` (weeks start on Monday), plus `"day"` for `date_add`. `date_add` counts are whole
numbers within ±100,000 and `left`/`right` counts whole and 0 or more; a literal that breaks this
is rejected, any other value gives an empty value.

No implicit conversion; `concat` alone takes any type. Empty values propagate except through
`coalesce`, `is_null`, `if` (an empty condition takes the else branch), `concat` (empty parts
are skipped) and three-valued `and`/`or`.

## Roles

- **Dimension**: row by row. References dimensions, dimension calculations and `row([m])`. All
  referenced tables must be reached from one of them (its **base**) through many-to-one joins.
- **Measure**: literals and aggregates. Each distinct aggregate is a **leaf** (a measure ref, or
  `agg` over a row expression); the engine computes leaves as hidden measures and evaluates the
  formula over them.

## Limits and expansion

References to other calculations are expanded inline. Each calculation's expanded size is
memoised and added as references are met, so a doubling chain is refused at the first excess
without being built. Limits (`CALC_LIMITS` in `@quackui/shared`): 2,000 characters, 200 expanded
operations, 20 nesting levels (a flat chain of one operator counts once), 20 distinct aggregates,
no cycles; dimensions need a field and measures an aggregate.

`identityProblems` checks ids (`mc:` for models, `rc:` for reports, no `~`, never a model item's
id). `calculationClosure` collects the calculations, with dependencies, that a set of fields uses.

```sh
scripts/bun.sh test --cwd packages/formula
```
