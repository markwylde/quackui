# Proposal

## Why

Admins can't review who changed access, reports or data settings (issue #55). QuackUI keeps only the latest editor of a record, and nothing at all for sign-ins, exports or deleted records.

## What Changes

- QuackUI records an audit entry for sign-ins (and refused ones), sign-outs, password changes and single sign-on linking; user, API token, group, grant and row-security changes; report, folder, model, source, schedule and destination edits; exports; and deliveries.
- Entries keep the names as they were, so they stay readable after a user or record is renamed or deleted. They never hold passwords, secrets, report definitions or query results.
- An entry commits together with the change it describes: neither exists without the other. Messages already sent and refused sign-ins are the exceptions: failing to record them is logged and changes nothing else.
- Admins get File › Audit log: newest first, filtered by search, kind, action, person, result and dates, with the details of the selected entry.
- Admins can export the filtered entries as CSV. The export is itself recorded.
- Admins set how long entries are kept (30 to 3650 days, or forever; 365 days to start with). Older entries are removed every hour.
- Browser commands for listing, exporting and retention.

## Capabilities

### New Capabilities
- `audit-log`: what is recorded, who may read it, filtering, export and retention.

### Modified Capabilities
- `app-shell`: the File menu lists Audit log for admins.
- `browser-commands`: adds audit log commands.

## Impact

- New migration with `audit_log` and `audit_settings`; new `apps/api/src/audit/`, `packages/shared/src/audit.ts` and an audit page in `apps/web`.
- API routes that change data (auth, SSO, users, access, row security, reports, folders, models, sources, schedules, destinations, deliveries, exports) records entries.
- Upgrades start with an empty log (a new installation's first entry is the bootstrap admin); nothing is reconstructed. Entries include IP addresses and email addresses; the README says so.
- Out of scope: recording reads, queries, runs and their cancellation (#56 covers usage), source rescans, and images uploaded but not yet saved in a report, shipping entries to another system, and tamper-proofing against someone with database access.
