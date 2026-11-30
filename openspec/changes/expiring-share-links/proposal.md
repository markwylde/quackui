# Proposal

## Why

A report can't be shown to someone who has no account (issue #58). People export and email files instead, which can't be withdrawn and don't expire.

## What Changes

- People who can edit a report create share links to it. A link always expires (1 to 365 days; the form starts at 7), can be revoked, and can have a password. The address is shown once; only a hash of its secret is stored.
- A link's row access is explicit: its creator picks one group, and viewers get that group's rows and columns (with Everyone's). Creators pick from their own groups and Everyone, admins from any group. User attributes give link viewers nothing.
- Opening a link shows a read-only page with current data and the prompt answers fixed when the link was made. Link viewers can't send queries, change prompts, drill or export.
- A link works only while its creator could still create it: active, able to edit the report, and in the group. Access is checked on every view.
- Share links are off until an admin turns them on in File › Share links. Turning them off stops every link at once. The page lists all links, and admins can revoke any of them.
- Creating, revoking and viewing links, and changing the setting, are in the audit log.

## Capabilities

### New Capabilities
- `share-links`: creating, protecting, expiring, revoking, viewing and administering links to a report for people without an account.

### Modified Capabilities
- `user-auth`: the share view endpoint needs no session, and the share page ignores a required password change.
- `report-content`: a share view carries the images its report uses.
- `audit-log`: share link events are recorded.
- `app-shell`: the share page opens without sign-in, and admins have File › Share links.
- `browser-commands`: commands to list and revoke links and to read and change the setting (not to create links).

## Impact

- New migration `0019_share_links.sql`; new `apps/api/src/share/`; a group-only principal in `apps/api/src/access`; the live part of `apps/api/src/export/service.ts` is shared with link views; rate limiting in `auth/ratelimit.ts`; the `auth.cleanup` job.
- `packages/shared` (schemas, audit actions); `apps/web` share page, Share dialog, File › Share links, browser commands, proxy timeout; README.
- Out of scope: interactive link views, embedding in other sites (#57), links to runs, rows chosen per link.
