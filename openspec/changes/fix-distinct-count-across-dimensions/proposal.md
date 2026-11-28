# Proposal

## Why

The Retail report builder can list Brand and Email together. Switching Email to Count distinct should count the distinct email values in those detail groups, but currently fails because the aggregate starts from the customer table.

## What Changes

- When a derived distinct count cannot reach the requested dimensions from its own table, select a shared starting table with the existing detail-query rules.
- Preserve the selected field, aggregate distinct values at the requested grain, and retain a structured error when a shared starting table is unavailable.

## Capabilities

### Modified Capabilities

- `query-engine` supports derived distinct counts across dimensions that share a join path.

## Impact

Query planning and Docker regression tests.
