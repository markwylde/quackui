# Design

## Context

`convert.ts` returns integers beyond ±2^53 and decimals of more than 15 significant digits as strings. `valueFits` in `packages/query` and `packages/report` accept only JSON numbers for number fields. Parameters bind as BIGINT (safe integers), DOUBLE (other numbers) or VARCHAR (strings). Drill copies raw result values into `eq` filters and needs no change of its own.

DuckDB (v2.0.1) behaviour found by experiment: comparing a VARCHAR parameter with a number column casts it to the column's type, failing when out of range and rounding extra decimals; HUGEINT against UHUGEINT compares as DOUBLE, so neighbours are equal; HUGEINT or UHUGEINT against DECIMAL casts to DECIMAL(38,s) and can overflow. `IN` and `BETWEEN` unify the types of all operands, so one DOUBLE operand makes the whole comparison DOUBLE.

## Goals / Non-Goals

**Goals:** any value returned for a number field filters that field exactly; no new runtime cast errors; existing number filters compile to the same SQL.

**Non-Goals:** precision of JSON numbers that are unsafe integers (already lossy when parsed); row rules and attributes, which state their own value limits; formulas.

## Decisions

**D1. One shared rule.** `isNumberText` in `packages/shared` accepts what results write (spec); query and report validation accept it for number fields. `rowValueFits` is separate and stays. Other numeric strings such as `"5"` stay an error, so a common value isn't cached under two forms. Spellings are kept as given: `"…993"` and `"…993.0"` are equal but cached separately. The size of a value isn't limited by the rule, because D2 handles values no type holds.

**D2. Compare by the field's type.** `filterSql` gets the DuckDB type of the expression. For an integer type or DECIMAL(p,s), the value is parsed with BigInt and checked against the type's range and scale:
- representable: `CAST($n AS <type>)`, which is exact and can't fail;
- not representable: equality is decided at compile time (`eq` FALSE, `ne` TRUE, dropped from lists), and order compares with the nearest lower representable value (`<` and `<=` become `<=` it, `>` and `>=` become `>` it), or is decided for every non-null row when the value is beyond the range.

Otherwise (floating point, calculations, and non-finite values on any type): `CAST($n AS DOUBLE)`. Casting to HUGEINT or falling back to DOUBLE was rejected: both make neighbours equal for some types or overflow.

**D3. Type of a measure.** Counts are BIGINT; min and max have the column's type; a sum is HUGEINT for integers (DOUBLE for UHUGEINT), DECIMAL(38,s) for decimals, else DOUBLE; averages and calculations are DOUBLE.

**D4. No mixed operand lists.** When a filter holds a number string, `between` renders as two comparisons, and safe integers on an integer or decimal field are compared like strings. `in` renders as `IN` of those values OR `IN` of the values compared as DOUBLE (other JSON numbers and non-finite values); `not_in` negates both. Null behaviour is unchanged. Filters of JSON numbers alone render as before. `ENGINE_VERSION` is bumped as the package README asks, so cached results are recomputed once.

**D5. Filter inputs.** `parseOne` decides on the text, before converting: without `+`, extra leading zeros or a trailing point, and with a digit before the point, a number string stays text unless it is a safe integer. Anything else, exponents included, becomes a number as before. Each input shows what was typed while it still means the input's value, so `1.0` isn't rewritten as `1` while more digits are typed, and a value set from elsewhere (Reset to default) is shown as it is. An input holding a non-finite value is a text input, as a number input would look empty.

## Risks / Trade-offs

- [JSON numbers that aren't safe integers still compare as DOUBLE, also beside strings in a list] → Unchanged; they lost precision before the API saw them.
- [The type of a sum is derived, not read from DuckDB] → Tests run each case against DuckDB.

## Migration Plan

None. Saved reports with number strings don't load on an older version of the filter validator: their filters show a problem until edited.
