# Proposal

## Why

Date filters only take fixed dates, so a "last 30 days" or "this month" report has to be edited by hand, and a scheduled run keeps reporting the same period.

## What Changes

- Add an **in period** filter for date fields: today, yesterday, last N days, weeks, months, quarters or years, this or previous week, month, quarter or year, and week, month, quarter and year to date.
- Use it in report filters, block filters and prompts, including prompt defaults and viewer answers (which may also be a fixed range).
- Resolve periods each time a query executes, in a stated time zone: the report's time zone, or the schedule's for scheduled runs. Weeks start on Monday.
- Show the resolved dates to viewers, record them on runs, and make cached results follow them.

Also: named **write features** stop older editors from damaging saved reports (later changes extend them), and resolved dates are recorded on runs so exports, deliveries and alert runs can carry them when those features land.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-engine`: the in period operator, its resolution and caching.
- `reports`: report time zone, filter and prompt controls, shared URLs.
- `report-runs`: time zone choice and recorded dates.
- `browser-commands`: periods in filter and prompt commands (introduced by `add-browser-command-api`).

## Impact

Apply order: sixth of nine, but implemented before `export-report-data` and `add-scheduled-delivery-and-alerts` landed; their period requirements (dates in files and messages) moved into those changes. It needs none of the earlier changes in code; those changes, when applied later, carry the period work for their own features.

Shared query, report and run contracts; query engine; report filter UI; run execution and one run migration; browser commands. Existing filters and reports are unchanged.
