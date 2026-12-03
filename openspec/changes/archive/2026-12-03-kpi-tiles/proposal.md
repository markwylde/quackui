# Proposal

## Why

Reports have no compact way to show a headline number. Authors fake one with a one-cell table or crosstab, which shows no target, no trend against an earlier period and no at-a-glance status (#45).

## What Changes

- New report block type **KPI** that shows one measure as a large formatted value.
- Optional **target**: a fixed number or another measure. The tile shows the target and the value as a percentage of it.
- Optional **comparison with a previous period**: the author picks a date field and the current period (for example "This month" or "Year to date") and compares with either the period before it or the same period a year earlier. The tile shows the earlier value, the change and the change in percent, with an up/down cue coloured by whether higher or lower is better.
- **Conditional formatting** on the value with the existing highlight rules (conditions, tones, bold, icons).
- KPI blocks work in sectioned tabs (one value per section), in runs (the comparison is stored as its own query part), in CSV/XLSX export (one row with value, target, comparison and change) and in PDF and print (rendered as on screen).
- The comparison shifts every period filter on the comparison's date field (the KPI's own period, block filters and report filters or period prompts), so a KPI follows a report's period prompt. The shift is resolved on the server with the same clock and time zone as the current period, and recorded in run and export period dates. Saved report and block filters keep accepting only the existing period tokens.
- KPI alerts: schedule alerts can watch a KPI's measure and target measure.
- New write feature `kpiTiles`: clients that don't declare it can't save reports containing KPI blocks.

Out of scope: sparklines or trend charts inside the tile, several measures in one tile, drill from a KPI, Turn into to or from KPI, comparisons other than the two above, colour scales on a single value.

## Capabilities

### New Capabilities

- `kpi-tiles`: the KPI block: its value, target, period comparison, status cues, formatting, behaviour in sections, runs, alerts and exports, and its write protection.

### Modified Capabilities

- `reports`: Turn into excludes KPI blocks.
- `report-export`: Block export covers KPI blocks.

## Impact

- `packages/shared`: `KpiBlockSchema`, block unions, `kpiTiles` write feature, derived period tokens, `comparison` run part.
- `packages/report`: KPI query specs, validation, readiness, fields, sections, KPI value shaping (target %, change, status).
- `packages/query`: accept and resolve derived (shifted) period tokens, through a parser only the engine uses.
- `packages/export`: KPI export table.
- `apps/api`: export service and runs handle the `comparison` part.
- `apps/web`: KPI view, insert menu, drop zones, properties (target, comparison, better direction, format, highlight rules), print/PDF, run document, browser commands.
- Migration `0021_kpi_run_part.sql` widens the `run_queries.part` CHECK constraint. No new dependency.
