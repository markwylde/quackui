# Design

## Context

A filter is `{ field, op, values? }` (`FilterSchema` in `packages/shared`), reused by report filters, block filters and query specs. The query engine normalises filters into a canonical form that is part of the cache key, validates them against the field's kind and renders `contains` as `strpos(x, ?) > 0` and `starts_with` as `starts_with(x, ?)`. The report package copies filters field by field when it builds query specs (`strip`, and one filter per answered prompt), so a new property is dropped unless those copies carry it.

## Goals / Non-Goals

**Goals:**

- Case-insensitive `contains` and `starts_with`, chosen per filter.
- Saved definitions keep their results without a migration.

**Non-Goals:**

- Other operators, conditional formatting, row security, accent folding, a server-wide or per-report default.

## Decisions

### D1. An opt-in `ignoreCase: true` flag; absent means case-sensitive

Saved filters have no flag, so "absent = case-sensitive" keeps every stored report, schedule, share link and API caller on today's results with no migration. `false` is accepted on any operator and means the same as absent; the editor only ever writes `true`.

Alternatives: new operators (`icontains`, `istarts_with`) double the operator lists, labels and prompt checks for one bit of meaning. A `matchCase` flag with "absent = insensitive" would need a migration stamping every saved filter and would still change API callers.

### D2. The editor defaults new text conditions to ignoring case

The default the issue asks to decide: the stored default stays case-sensitive (D1), and the editor's default for a filter newly given `contains` or `starts_with` is `ignoreCase: true`, because that is what someone typing a search term expects. The dialog shows a "Match case" checkbox: clear = `ignoreCase: true`, ticked = no flag. Switching between the two text conditions keeps the choice; switching to another condition drops the flag; switching from another condition to a text one sets it, also when the filter was a text condition earlier in the same dialog. Opening a saved filter and saving it with its condition unchanged never changes it.

### D3. Lower-case both sides in SQL

`strpos(lower(x), lower(?)) > 0` and `starts_with(lower(x), lower(?))`. The value stays a bound parameter. `ILIKE` would need `%`, `_` and `\` in the value escaped; `lower()` on both sides has no pattern syntax. The contract is exactly that: a literal substring or prefix test after DuckDB lower-cases both operands. DuckDB's `lower` is Unicode-aware, does not fold accents and does not expand characters (`ß` stays `ß`, so `STRASSE` does not match `Straße`). Measure filters go through the same renderer, so text Min/Max measures get it too.

### D4. Canonical form carries the flag only when it matters

Normalisation emits `ignoreCase: true` only for a truthy flag, so `false`/absent share a cache key (they mean the same) and filters with a different effective setting do not. Validation refuses a truthy flag on other operators with the existing `filter_op` problem (query API: 400 `invalid_query`; report validation: a filter problem), so a caller is never left believing `eq` ignored case.

### D5. Descriptions

Filter text keeps its current wording for case-sensitive filters and appends "(any case)" for filters that ignore case, in both the editor chip (`describeFilter`) and export/print facts (`filterText`, including the prompt facts `describeContext` builds from an answer or default). Saved reports' descriptions therefore do not change. A prompt's editor chip shows only its label, as today, and block filters are not listed in export facts today; neither changes.

### D6. Write protection

A new write feature `caseInsensitiveFilters` joins `WRITE_FEATURES`. `writeFeaturesUsed` reports it when any report or block filter has `ignoreCase: true`, so the existing check refuses a save from a client that did not declare it (an editor tab loaded before the upgrade would otherwise strip the unknown property and change the report's results).

### D7. Share links

A link records each answered prompt's `{ field, op }` and stops answering when they change, because a prompt that filters differently could show more than was shared. The signature gains `ignoreCase: true` when set; a recorded signature without it counts as case-sensitive, so existing links keep working until the prompt's case setting is changed. Any change of the setting stops the link, in either direction, to keep the rule simple.

## Risks / Trade-offs

- [`lower()` on the column costs more per row and hides the column from the optimiser] → not measured; only filters that opt in pay it, and `strpos` on raw text already scans.
- [Reports made before and after the change behave differently for the same visible condition] → the "Match case" box and the "(any case)" suffix make the setting visible.
