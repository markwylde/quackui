# Tasks

Requires changes 1–4 (folders and permissions, row-level security, OIDC SSO, report export) to be implemented.

## 1. Destinations and secrets

- [x] 1.1 Add the migration (next free number) for the design D1 tables and columns, and verify a migration test over existing schedules and runs, including cascade deletion of deliveries and attempts when runs are purged or deleted
- [x] 1.2 Add `QUACKUI_SECRET_KEY` handling and the encryption helper, and verify tests for round trip, tampering, wrong key, swapped fields, missing and malformed keys
- [x] 1.3 Add shared contracts and destination routes (admin CRUD, editor names list, in-use delete refusal, secret re-entry on connection changes), and verify integration tests that no response or log holds a secret

## 2. Authorization

- [x] 2.1 Check that change 1's owner rule applies to delivery schedules (a save of deliveries or an alert transfers ownership; `owner_unavailable` fails the run), and verify integration tests for disabled, deleted and demoted owners at fire and at execution, with a failure notice
- [x] 2.2 Add `authorizeAttempt` (design D3) on `canViewRunData`, and verify tests for matching and non-matching users, a user without report access, outside addresses, Slack and webhooks with security off, on, and on with no rules, conditional and unconditional sends, a stale SSO-verified email, changed rules, revoked owner or sender, and edited or removed deliveries and destinations

## 3. Senders

- [x] 3.1 Add the SMTP sender (library confirmed on Bun, TLS modes, one message per recipient, header safety) and verify against a throwaway SMTP server in `compose.test.yml`, including temporary and permanent rejections, header injection, escaped HTML in report names and notes, safe Test categories and refused credentials without TLS
- [x] 3.2 Add the Slack sender with file upload and verify against a fake Slack API: success, not-in-channel, rate limit, mention and `<url|text>` link escaping, redirects, lookalike upload hosts and oversized responses
- [x] 3.3 Add the webhook sender, signature and network guard with connection pinning, and verify tests for every blocked address class and notation, mixed DNS answers, rebinding, redirects, TLS hostname checks, response limits, the host allowlist (still HTTPS only) and the documented body shape

## 4. Delivery pipeline

- [x] 4.1 Add deliveries to the schedule API (targets, domain list, public address, limits, preserved when omitted) and verify validation and permission tests
- [x] 4.2 Create deliveries in the run-finishing and reconcile transactions, and verify tests for succeeded, partial, failed, cancelled, skipped, manual and restart-interrupted runs
- [x] 4.3 Add the `reports.deliver` worker with per-attempt rechecks, export attachments, size limits, link-only content and retries, and verify integration tests including renderer failure, cancellation by each design D3 check for files, inline rows and alert values, restart with pending work, and that link-only messages contain no result values, answers or error text
- [x] 4.4 Add send-on-demand, manual retry and history routes, and verify 403-before-lookup, 404 for hidden runs, view-only folder access, differing row filters, and retry of an edited delivery

## 5. Alerts

- [x] 5.1 Add the alert contract, validation and a pure evaluator in `packages/report` (design D4 inputs), and verify unit tests for each comparison, every chart template with a measure, `unavailableChart`, empty values, no rows, truncation with and without a match, table, chart and crosstab Max rows, a match only beyond the displayed columns or categories, large numbers sent as strings (compared exactly) and missing blocks
- [x] 5.2 Evaluate during runs, keep schedule state with `alert_state_key` and `config_rev`, and gate deliveries, notices and alert results, and verify integration tests for every `report-alerts` scenario, resets for each state-key part, rows dropped from the snapshot, an edit during a run queuing nothing, and no alert data in any response to a caller failing `canViewRunData`

## 6. Web interface

- [x] 6.1 Add the admin File › Destinations page and navigation entry with write-only secrets and Test, and verify component tests for admin and non-admin navigation
- [x] 6.2 Add delivery and alert sections to the schedule dialog with the ownership notice and, for secured models, what ineligible targets will get (link only, or nothing for alerts), and show alert state in the Schedules tab, verified by component tests
- [x] 6.3 Add Send, delivery history with Retry on failed deliveries, and alert outcome to the run document, and verify component tests for viewers, view-only editors and differing row access
- [x] 6.4 Add the matching `window.quack` commands without exposing stored secrets, and verify the command coverage test passes

## 7. Documentation and integration

- [x] 7.1 Document destinations, Slack scopes, webhook signature verification, the secret key and its backup, ownership, recipient protection, alert re-arming when a report is saved, internal CA trust for allowlisted webhooks and new settings in README, `.env.example` and Compose, and verify names match `config.ts`
- [x] 7.2 Add a Playwright flow that configures an email destination, schedules a delivery with an alert and checks the captured message and history, and verify `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`, typecheck and lint pass

## 8. Relative date periods

- [x] 8.1 (from add-relative-date-filters 4.2) State dates only in data-carrying messages; verify delivery tests for full and link-only messages and that a moving period keeps `on_change` state

## 9. Calculated fields

- [x] 9.1 (from add-calculated-fields 4.3 and 5.1) Accept calculations in alert conditions and deliveries; verify an alert on one authored calculation through a scheduled run
