# Design

## Context

`users.must_change_password` is set only for a default bootstrap password, and is cleared by any password reset. Only the web app reads it. Every API route goes through `handler()`, whose access levels are `public`, `optional` (sign out and `GET /api/auth/me`) and a minimum role.

## Goals / Non-Goals

**Goals:** enforcement on the server by default for every present and future route; bootstrap, new and reset accounts.

**Non-Goals:** password expiry or strength rules, invitation links, forcing a change on existing unflagged accounts.

## Decisions

**D1. Gate in `handler()`, denying by default.** Whenever `handler()` resolves a restricted session, and before the role check, the route throws 403 `password_change_required` unless it opts in with `allowPasswordChangePending`. `me`, sign-out and the password change opt in. This covers optional-session routes too, so a future one is refused unless it opts in. Public routes resolve no session and the Origin check still runs first. The public OIDC callback loads the linking session itself, so it also refuses a restricted one (a link started before an upgrade). A per-route list would miss new routes. 403 rather than 401, because the session is valid and a 401 sends the web app to sign-in.

**D2. The gate is per session method.** `loadSession` reports `mustChangePassword` only for password sessions; `/api/auth/me` and the login response therefore describe the current session, while the Users list describes the account. An SSO session never used the password and its owner may not know it; the account stays flagged, so a later password sign-in is restricted. The password change response is always unflagged.

**D3. Set the flag wherever an admin sets a password.** Create and reset set it, also when admins reset their own through Users, so there is one rule. Reset already ends the account's sessions, so no open window turns into a restricted one. Only the account's own password change clears it.

**D4. A new password must differ from the current one.** Otherwise the requirement can be met by resubmitting the same password. The shared request schema compares the two submitted strings, so it is rejected before any hash work, whether or not the current one is right. Since the route then proves the submitted current password, comparing strings is enough. Applies to every change.

**D5. The web app swaps the whole window.** `App` renders the change page in place of `Shell`, so no document, query or command context mounts. It removes cached queries other than the current user when it mounts, so data from another account that used this window cannot reappear. The address is untouched, so `Shell` opens the requested page afterwards. A 403 `password_change_required` refetches the current user, covering a window whose cookie now belongs to another account. Self-updates through commands refetch the current user instead of caching an account-level record (D2).

**D6. Commands.** The workspace is not mounted, so a check needing a command's own context would report `context_unavailable`. The session commands provide a restriction, read from the cached current user so it is right before the next render, that `commandsFor` checks first, denying every command unless it opts in (`auth.inspect`, `auth.options`, `auth.changePassword`, `auth.signOut`). `auth.signOut` moves to the session commands and signs out directly when there is no workspace.

**D7. Smoke test.** It must not give a real install a published password, so on a required change it needs `SMOKE_NEW_PASSWORD` and fails with instructions without it. Reruns use `SMOKE_PASSWORD` with the new one. Credentials are JSON-escaped.

## Risks / Trade-offs

- [Provisioning scripts that sign in as the default admin break] → Set `QUACKUI_ADMIN_PASSWORD`, or change the password through the API; README says so.
- [An install still on the default password is locked to the change page at upgrade] → Intended; the admin only needs the password they already sign in with.
- [Anyone who knows the published default password can make the change first] → Set `QUACKUI_ADMIN_PASSWORD` before exposing a new install; README says so.
- [Passwords set by an admin before this change stay usable] → Admins can reset them.

- [A default-password admin with unsaved edits when the server is upgraded loses them, as the window is replaced] → Accepted: it can happen once, only at the upgrade.

## Migration Plan

No migration. Default-password admins already flagged are restricted from their next request. An API running the previous version, after a rollback or beside the new one, does not enforce the change and its password reset clears the flag.
