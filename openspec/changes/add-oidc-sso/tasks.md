# Tasks

Requires changes 1, `add-folders-and-permissions`, and 2, `add-row-level-security`.

## 1. Configuration and schema

- [x] 1.1 Add and validate the D1 settings in config, `.env.example` and compose files; verify tests for off, complete, partial and invalid settings
- [x] 1.2 Add the next free migration (identities with verified email, flows, nullable password, session method and issuer, managed memberships); verify migration tests with existing users and sessions
- [x] 1.3 Add `openid-client` and a fake provider test fixture; verify under Bun in `scripts/test.sh` that discovery, token exchange and signature validation work

## 2. Sign-in flow

- [x] 2.1 Implement options, start and callback routes with state cookie, PKCE and return path; verify success, forged, replayed, expired, invalid-token, external-return, provider-down, plain-HTTP discovered endpoint and replaced-session tests
- [x] 2.2 Implement identity checks, email linking and provisioning; verify every identity and linking scenario, including unlinked and bootstrap admins, issuer change, identical refusal codes, last verified email update and clearing, and concurrent first sign-in
- [x] 2.3 Add the shared start rate limit and purge expired `oidc_flows` in `cleanupSessions`; verify the 31st start is 429 and expired rows are removed
- [x] 2.4 Add the UserInfo fallback with subject match and the indivisible email pair (D2); verify split-claim and subject-mismatch tests
- [x] 2.5 Implement account linking (D5); verify password re-entry, CSRF, same-session binding, subject conflicts and an admin linking after an issuer change

## 3. Sessions and password policy

- [x] 3.1 Record the sign-in method and enforce maximum age and policy; verify session tests including demotion, SSO turned off and issuer change
- [x] 3.2 Support passwordless accounts in login, password change, reset and user listing; verify generic errors, that unknown, passwordless and policy-refused logins each perform one password verification, rate limiting and the default-password banner
- [x] 3.3 Log a startup warning when password sign-in is admins-only and no active admin has a password; verify with a startup test

## 4. Group mapping

- [x] 4.1 Implement group sync in the sign-in transaction; verify add, remove, unmapped retention, missing claim, unknown group and Everyone tests
- [x] 4.2 Add managed provenance and startup reconciliation (D7); verify removed-mapping, renamed-group, manual-membership and SSO-off tests

## 5. Web and documentation

- [x] 5.1 Update the login page, Account including Link single sign-on, File › Users, managed-group markers and browser session commands; verify component and command coverage tests
- [x] 5.2 Document provider setup, variables, trust requirement, admin linking, issuer changes, recovery and turning SSO off in the README; verify the setup steps against the test provider

## 6. Integration

- [ ] 6.1 Add an e2e SSO sign-in against the test provider; verify `scripts/e2e.sh` passes
- [ ] 6.2 Run `scripts/test.sh`, typecheck, lint and `scripts/smoke.sh`; verify all pass with SSO off
