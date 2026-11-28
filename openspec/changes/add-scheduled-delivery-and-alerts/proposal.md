# Proposal

## Why

Scheduled runs only save to History, so people must open QuackUI to learn anything. Reports need to reach people, and to speak up when a number crosses a line.

## What Changes

- Admins configure delivery destinations: **Email** (SMTP), **Slack** (bot token) and **Webhook** (signed requests). Secrets are encrypted at rest and never returned.
- A schedule can have deliveries. Editors can also send a finished run on demand. Messages carry a link and, when allowed, PDF, XLSX or CSV files.
- Delivery attempts, retries and outcomes are recorded and shown with the run.
- A schedule can have one alert: a condition on a block's measure, checked on each scheduled run, delivering every time it is true or only when it changes from false to true. A run or block that fails never counts as "false".
- Each schedule has an owner, whose access produces its content. Whoever last saves the schedule becomes the owner.
- A recipient who is a QuackUI user gets data only if they may read that run's results. On models without row security, outside addresses, Slack and webhooks may get data.
- On models with row security, data goes only to those eligible users at their confirmed account address. Others get a link for unconditional deliveries and **nothing** for alert-triggered ones.

## Capabilities

### New Capabilities

- `report-delivery`: destinations, schedule and on-demand delivery, message contents, recipient data protection, retries and delivery history.
- `report-alerts`: schedule alert conditions, how they are evaluated and when they cause delivery.

### Modified Capabilities

- `app-shell`: admins get **Destinations** in File navigation.

## Impact

- Apply order is fixed, and each change depends on all earlier ones: 1 `add-folders-and-permissions`, 2 `add-row-level-security`, 3 `add-oidc-sso`, 4 `export-report-data`, 5 **`add-scheduled-delivery-and-alerts`**, 6 `add-relative-date-filters`, 7 `add-calculated-fields`, 8 `add-conditional-formatting`, 9 `add-report-tabs-and-content`. Changes 6–9 add their own delivery requirements and tasks.
- New migration (next free number): destinations, schedule deliveries, alerts, alert results, delivery records.
- `apps/api`: destination and delivery routes, a pg-boss delivery queue, SMTP, Slack and webhook senders. A new SMTP library.
- `apps/web`: an admin Destinations page, delivery and alert sections in the schedule dialog, Send and delivery history on runs, browser commands.
- New settings: `QUACKUI_SECRET_KEY` and `QUACKUI_DELIVERY_*`. Delivery also needs `QUACKUI_PUBLIC_URL`.
- Uses schedule ownership (`owner_id`, `run_as`) from change 1, `canViewRunData` and run access keys from change 2, and the last IdP-verified email from change 3.
- The API gains outbound network traffic to admin-configured services.
