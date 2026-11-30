# Proposal

## Why

Users who forget their password need an admin to reset it (issue #59).

## What Changes

- The sign-in page offers **Forgot password?** when password reset email is set up. It asks for an email address and always answers the same way.
- An eligible account gets an email with a single-use link that expires after one hour. The link opens a page where the user chooses a new password.
- Requests are rate limited per email and per client IP.
- A completed reset ends every session of the account, revokes its API tokens, meets a required password change and lifts the account's failed sign-in limit.
- An admin chooses one email destination to send account email. Until one is chosen and enabled, nothing is offered.
- Requests and resets are in the audit log.

Not included: accounts without a password (they use single sign-on), admins-only password policy exceptions, invitation email, a notice after a password changes, and signing in automatically after a reset.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: forgotten-password requests and resets; the public endpoints that serve them.
- `report-delivery`: an email destination can be chosen for account email.
- `api-tokens`: a reset by link revokes tokens.
- `audit-log`: reset requests and resets are recorded.
- `app-shell`: forgotten-password and reset pages, which the sign-in gate lets through.
- `browser-commands`: commands for requesting a reset, resetting and choosing the destination.

## Impact

`apps/api/src/auth`, `apps/api/src/delivery`, `apps/api/src/jobs.ts`, a migration, `packages/shared`, `apps/web/src` (sign-in, reset pages, Destinations, commands), README, tests and e2e. No new configuration: it uses `QUACKUI_PUBLIC_URL` and `QUACKUI_SECRET_KEY`, which destinations already need.
