# Tasks

## 1. Data and delivery

- [x] 1.1 Migration `0019_password_reset.sql`: `account_email_destination` and `password_resets` tables
- [x] 1.2 Shared schemas: options, forgot and reset requests, destination `accountEmail`, audit actions
- [x] 1.3 Split `sendEmail` so it can send a ready-made message; add account email sending to `DestinationService`; verify with sender tests
- [x] 1.4 `PUT /api/destinations/:id/account-email`, audited, without touching revision or deliveries; verify with destination tests (move, concurrent moves, clearing, deletion, non-email, edit keeps, pending deliveries kept, editor can't see or choose, tokens refused, no-op records nothing)

## 2. Reset

- [x] 2.1 Request endpoint with limits, availability in options; verify identical responses, 404 when unavailable, limits (per email with variants, per IP, concurrent, refused not counted, separate from sign-in), queue failure, Origin
- [x] 2.2 Worker: eligibility, token, email, retry, audit; verify with a fake SMTP server for each ineligible case, allowed domains, forged host, destination switched or disabled while queued, undecryptable secrets, retries and the single final entry without link or token
- [x] 2.3 Reset endpoint: single use, expiry, epoch, eligibility, concurrent use of one and of two links, same password, required change, sessions including a racing sign-in, API tokens, email but not IP sign-in limit, audit actor and item; verify with integration tests
- [x] 2.4 Purge expired tokens in auth cleanup; add the new routes to the route coverage tests

## 3. Web

- [x] 3.1 Forgot and reset pages, sign-in link and notice, open to any session; verify with web tests
- [x] 3.2 Destinations: show and choose the account email destination; audit labels; verify with web tests
- [x] 3.3 Browser commands and their coverage map; verify with the coverage test and that they work signed out, are refused while restricted, and need an admin where due

## 4. Docs and integration

- [x] 4.1 README: setting up password reset email, what a reset ends
- [x] 4.2 e2e: request a link, read it from the mail server, reset, sign in; light and dark screenshots
- [x] 4.3 Run lint, typecheck, the full test suite and e2e in Docker and verify all pass
