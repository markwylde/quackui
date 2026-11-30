# Design

## Context

Email goes through admin-managed, encrypted email destinations and nodemailer (`delivery/email.ts`), whose messages are about reports. Jobs run on pg-boss. `users.auth_epoch` invalidates sessions and tokens when a password changes or an account is disabled. Failed sign-ins are counted in `login_attempts` per email and IP.

## Goals / Non-Goals

**Goals:** a self-service reset that reveals nothing about accounts, works on the existing mail settings and never stores a usable link.

**Non-Goals:** password reset for accounts without a password, invitations, other account email.

## Decisions

**D1. One chosen email destination.** The one-row table `account_email_destination` (cleared when the destination is deleted) names the destination that sends account email. Set by `PUT /api/destinations/:id/account-email {enabled}`, separate from the edit endpoint because an edit bumps the revision and cancels pending deliveries. Choosing another moves it, in one transaction with its audit entries under an advisory lock, so concurrent choices leave exactly one; being its own table, it locks no destination row against a schedule being saved. Picking any enabled email destination by itself would use mail settings meant for reports without an admin deciding to. Separate SMTP environment settings would duplicate secrets.

**D2. Available or not, for everyone alike.** Reset is available when the public URL and secret key are set and the chosen destination is enabled. `GET /api/auth/options` adds `passwordReset`. When unavailable, the request endpoint is 404 whatever the email. An already sent link still works. Whether stored credentials decrypt and the mail server answers is learnt only when sending, so those failures show in the audit log, not in the offer. The worker uses the destination chosen when it sends, so an edit, switch or disable applies to queued requests too; with none, the request fails with a reason.

**D3. The request does no account work.** `POST /api/auth/forgot-password` validates the address, checks the limits, enqueues a job with the address and IP, and answers 204. The worker looks up the account, so neither response nor timing depends on it. The job holds no token; the token is made in the worker just before sending and only its SHA-256 is stored. If queueing fails the request is a 500 for any email and its count is undone. Jobs not handled within an hour are dropped and finished ones deleted an hour later, because the payload is a typed address.

**D4. Eligibility is checked twice.** The worker and the reset both require an active account with a password that the password policy lets sign in, so a link cannot bypass SSO or admins-only. The worker also requires the address to be in the destination's allowed domains.

**D5. Token.** 32 random bytes; row `password_resets(id = sha256, user_id, auth_epoch, expires_at)`. Valid while unexpired and its epoch equals the user's, so any other password change, admin reset or disable ends it. A role change deletes the account's links; the worker makes one under the user's row lock, so none slips past it. Several links may be outstanding, so requesting one cannot cancel another; a reset bumps the epoch, ending them all. The reset takes the user row lock, then deletes the token row and proceeds only if one was deleted, so concurrent uses succeed once. A refused new password rolls back and leaves the link usable. Expired rows go in the hourly auth cleanup.

**D6. The link.** `<QUACKUI_PUBLIC_URL>/reset-password#token=…`, never from request headers, so a forged Host cannot redirect it. The token is in the fragment, so no server or proxy log or Referer holds it. The page removes it from the address bar and posts it on submit; opening the link changes nothing, so mail scanners cannot use it up.

**D7. Effects.** Same as an admin reset for sessions and API tokens, since a forgotten password and a taken account look alike; the page says so. `must_change_password` is cleared because the user chose the password, which must differ from the current one (verified under the lock). The account's `email:` sign-in failures are deleted, as a user who forgot their password has usually reached the limit; the IP limit stays. No session is created, and a refused link is a 400, not a 401, which would send the web app to sign-in.

**D8. Limits.** 3 requests per email and 20 per IP in 15 minutes, counted in `login_attempts` under their own keys; a refused one is not counted. 429 on an email limit reveals nothing, as unknown emails count too. Both keys are admitted together under locks, as for sign-in. Anyone can use up an address's limit, which delays its owner's own request by at most the window; the emails those requests cause reach the owner. The reset endpoint needs no limit: a 256-bit token cannot be guessed, and password hashing happens only after the token is found valid.

**D9. Sending.** Temporary failures retry up to 3 times with backoff, each with its own link; links of failed tries are kept, since a try that timed out may have arrived, and end by use or expiry. Sending is at least once: a crash after the mail server accepted can send another. The final outcome is recorded in the audit log; the destination's server words never are. `sendEmail` is split so the SMTP part takes ready-made subject and bodies.

## Risks / Trade-offs

- [An admin who manages destinations could point account email at their own server] → Admins can already set any password.
- [Someone with a user's mailbox can reset the password] → Inherent; SSO-only accounts and admins-only policy are excluded.
- [A public URL without HTTPS or a destination without TLS exposes the link in transit] → Not refused: such installs already send passwords the same way on sign-in. README recommends both.
- [Single sign-on sessions also end] → A reset ends every session, as an admin reset does.
- [API tokens stop working after a reset] → Stated on the page and in the README.

## Migration Plan

`0019_password_reset.sql` adds two tables. Off until an admin chooses a destination. Rolling back leaves them unused.
