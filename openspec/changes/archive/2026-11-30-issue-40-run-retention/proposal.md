# Proposal

## Why

Run retention counts every finished run of a report together, whatever started it. Viewers may start manual runs, so enough of them delete the report's scheduled history, and a frequent schedule deletes that of a rare one (issue #40).

## What Changes

- `QUACKUI_RUN_RETENTION` applies separately to a report's manual runs and to each of its schedules.
- Scheduled runs whose schedule was deleted are kept as one further group per report, with the same limit.

Not changed: the setting's name, default and range, the hourly job, and what is never deleted (queued and running runs, and runs with pending deliveries).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `report-runs`: Run retention counts manual runs and each schedule's runs separately.

## Impact

`apps/api` (`RunService.purge`), its tests, and the setting's comment in `.env.example`. No migration and no API change. A report can now hold more finished runs than before: up to the limit for each of its groups.
