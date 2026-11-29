# Proposal

## Why

The default bootstrap password only shows a message the admin can ignore, and a password an admin sets for someone else is never required to change, so the admin can keep using it (issue #60).

## What Changes

- A password session of an account that must change its password can only read its own user, change the password and sign out. The server refuses everything else with 403 `password_change_required`.
- **BREAKING** for scripts: the default bootstrap password, and passwords set when an admin creates a user or resets one, no longer give access to the API until changed.
- Linking single sign-on cannot be started or completed by a restricted session.
- A new password must differ from the current one.
- The web app replaces the desktop window with a change-password page until the password is changed, then continues to the page first requested. The message bar goes, as nothing else used it.
- Browser commands other than inspecting the session and sign-in methods, changing the password and signing out are unavailable meanwhile. `workspace.inspect` no longer has `messages`, whose only message was this one.
- `scripts/smoke.sh` changes a required password to `SMOKE_NEW_PASSWORD`.

Not changed: a bootstrap password the operator configures is their own choice and is not forced to change. Single sign-on sessions are not restricted, because they did not use the password. Accounts whose admin-set password predates this change are not flagged, because nothing records whether it was changed since.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: required password change replaces the default credential warning; new and reset accounts must change; a new password must differ.
- `app-shell`: the message bar requirement is removed; sign-in and account pages allow for a required change.
- `single-sign-on`: linking needs an unrestricted session.
- `browser-commands`: commands available while a change is required.

## Impact

`apps/api/src/http.ts`, `apps/api/src/auth`, `apps/api/src/users`, `apps/web/src` (entry, Account, Users, commands), `scripts/smoke.sh`, README, tests and e2e. No migration: `users.must_change_password` exists.
