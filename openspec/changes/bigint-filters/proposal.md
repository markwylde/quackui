# Proposal

## Why

Query results return integers beyond ±2^53 and long decimals as strings to keep their precision, but number filters accept only JSON numbers. A value a query returned therefore can't filter the same field: the API answers `invalid_query`, drilling into it fails, and typing it into a filter silently rounds it to another value (issue #38).

## What Changes

- Number filters also accept the strings results use for numbers: exact integers and decimals, and `NaN`, `Infinity` and `-Infinity`.
- Such values are compared exactly on integer and decimal fields, including in lists and ranges that mix them with JSON numbers.
- Report filters, prompt answers and drill accept them by the same rule.
- The filter editor keeps a typed number's digits when JavaScript can't hold it exactly.

Not changed: JSON number filters, result format, row-rule and user-attribute values (still JSON numbers, with their own limits), formula literals and alert thresholds.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: exact number strings in filters.
- `reports`: filters, prompts and drill keep exact number values.

## Impact

`packages/shared` (value rule), `packages/query` (validation and SQL), `packages/report` (validation), `apps/web` (filter input), tests. No migration, no API shape change: filter values were already strings, numbers or booleans.
