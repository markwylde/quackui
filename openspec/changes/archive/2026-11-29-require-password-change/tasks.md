# Tasks

## 1. API

- [x] 1.1 Refuse restricted sessions in `handler()` unless a route opts in, and in the OIDC link callback; adapt the shared API fixtures; verify with integration tests that every registered non-public route is refused for an admin, that `me`, password change and sign-out work, and that a link cannot complete
- [x] 1.2 Report the requirement per session method; verify with SSO integration tests (SSO session unrestricted, later password sign-in restricted)
- [x] 1.3 Set the flag on create and reset, clear it on the account's own change; verify with integration tests for bootstrap (default and configured), new, reset, repeated reset, an admin's own reset and failed change
- [x] 1.4 Reject a new password equal to the current one; verify with integration tests, including a wrong current password

## 2. Web

- [x] 2.1 Show the change-password page in place of the desktop window, with sign-out, keeping the requested address; clear cached data; refetch the user on a `password_change_required` response; verify with web tests, including a switch of account
- [x] 2.2 Remove the message bar; update Users dialog wording and refresh the list after a reset; verify with web tests
- [x] 2.3 Restrict commands and move sign-out to the session commands; verify help and invocation, that no request is sent, and that the unsaved-changes prompt still shows on an ordinary sign-out

## 3. Tooling and docs

- [x] 3.1 Change a required password in `scripts/smoke.sh` with `SMOKE_NEW_PASSWORD`; verify against a fresh stack without it, with it and on a rerun, with a password needing JSON escapes
- [x] 3.2 Update README and `.env.example` (default password, upgrades) and the smoke command in AGENTS.md

## 4. Integration

- [x] 4.1 Update e2e: first sign-in for admin, editor and viewer; capture light and dark screenshots of the change page
- [x] 4.2 Run lint, typecheck, the full test suite and e2e in Docker and verify all pass
