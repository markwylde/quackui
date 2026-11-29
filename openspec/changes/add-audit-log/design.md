# Design

## Context

Mutating routes go through `handler()`; most write inside one `sql.begin`, some with a single statement. Schedules, destinations and deliveries write in services that only routes and the job worker call. SSO sign-in runs in one transaction that also syncs groups. Pages of history use keyset cursors (File › Runs). CSV writing with formula guards lives in `packages/export`.

## Goals / Non-Goals

**Goals:** one small function writes entries, in the transaction of the change; a fixed list of actions shared by API and web; details that answer "what changed".

**Non-Goals:** recording at the HTTP layer, diffs of definitions (version history is #43), cryptographic tamper evidence, streaming exports, forwarding entries.

## Decisions

- **D1: Explicit records, not middleware.** Middleware sees requests, not outcomes: it can't name what changed, can't join the transaction and would record no-ops. `ctx.audit(tx, entry)` (a `Ctx` method that fills in actor and IP) is called in each write's transaction. Single-statement writes get a transaction. Source upload writes its entry before moving the file, so a failed entry leaves no file; the file of a deleted source goes after the commit, as before. Database triggers were rejected: they don't know the actor or the meaning.
- **D2: One table, no foreign keys.** `audit_log(id bigint identity, at, actor_kind user|system|anonymous, actor_id, actor_name, actor_email, action, outcome, target_type, target_id, target_name, ip, details jsonb)`. Names are copied, so entries outlive users and records. Indexed on `(at DESC, id DESC)` and `(actor_id, at DESC, id DESC)`. `at` defaults to `clock_timestamp()` so entries of one transaction keep their order.
- **D3: Actions are dotted strings from a shared list, each in one kind** (`sign_in`, `access`, `edit`, `export`, `delivery`). The column is text and readers accept unknown actions, so a rollback can still show newer entries. The kind filter becomes a list of actions.
- **D4: Details are built from an allow-list per action**, never by copying a request. Changes are `{field: {from, to}}`. Row conditions keep 20 values and a count. `record` also enforces limits whatever the caller passes: text is cut at 500 characters, lists at 50 items plus a count of the rest, and details over 16 KB become `{truncated: true}`. Destination entries hold name, type, enabled and whether a secret was replaced, nothing else.
- **D5: No-op requests record nothing** where the write can tell (same role, same grants, member already there). An identical grant save that acknowledges an overlap does record. A membership merely becoming managed by SSO is not a change of access and isn't recorded. Row rule saves always bump the policy revision and always record. Grants are compared under the row lock the write takes. Updates that always create a revision (reports, models, schedules, destinations) always record.
- **D6: Refused sign-ins.** The entry is anonymous; its item is the email typed (and the account's id if there is one) and its reason is one of `unknown_email`, `wrong_password`, `disabled`, `password_not_allowed`, or the SSO code. One insert with the same shape happens on every refused path, after the one password verification, so timing still reveals nothing. If it fails the refusal is still answered and the error logged: there is no change to hold back, and a 500 would distinguish refusals. 429s are not recorded: the limiter bounds what an attacker can write to 50 entries per IP and 10 per email in 15 minutes. SSO refusals are recorded only once a pending flow was consumed, which the start limit bounds. The success entry commits with the new session and the removal of the one it replaces.
- **D7: Exports are recorded after the file is made and before it is returned**, in the route, so a delivery's attachments don't count as exports.
- **D8: Deliveries.** The final update returns the row only when it changed, and the entry is written in that transaction: `delivered` or `failed`. `cancelled` and `not_sent` send nothing and are visible in the run. A send can't be rolled back, so the outcome entry is written in a savepoint (like the outbox's `contained`): if it fails, the delivery's final state still commits and nothing is sent again. Reconciliation's `interrupted` failure records the same way. A destination test records after sending with its outcome; a failure to record is logged. Accepting a manual send or retry records in its transaction like any change. Manual sends act as the sender, scheduled ones as system; the actor fields of a sender are read in the same transaction.
- **D9: System actors.** SSO group sync, start-up reconciliation and bootstrap use actor kind `system` with a name (`Single sign-on`, `Startup`, `Scheduler`).
- **D10: Reading.** `GET /api/audit` with filters and an `at|id` cursor at microsecond precision. It is a live view: an entry that commits late with an earlier time may sort into a page already read, and purge may remove entries between pages. Text uses `ILIKE` with escaped wildcards. `POST /api/audit/export` takes the same filters in its body, because it writes an entry, and needs the origin check. It takes a slot of the report export limiter, reads in batches of 2,000 up to 50,000 rows in one read-only snapshot, stops on cancellation or timeout, and refuses past the row limit or `QUACKUI_EXPORT_MAX_MB`. The entry for the export is written after the read, so the file doesn't hold itself, and before the bytes are returned. It keeps the filters, search text included: it is as private as the log.
- **D11: Retention is a database setting** (`audit_settings`, one row) rather than an environment variable, because admins set it in the app. NULL is forever. The hourly `audit.purge` job holds the settings row with `FOR SHARE` while deleting, so a change waits for it and a purge starting later sees the new value. Saving sends the value the admin saw (`expected`) and gets 409 if it moved, so a stale page can't turn an extension into a shortening. The 30-day floor means an admin can't quickly erase their tracks, and lowering it is itself recorded and kept for at least 30 days.
- **D12: Page.** File › Audit log follows File › Runs: filters in the address (the search text stays out of browser history), a grid, a preview, Load more. Dates are whole days in the browser's zone, sent as instants.

## Risks / Trade-offs

- [A new route forgets to record] → a test lists every mutating route (and the SSO callback) and fails for one that is in neither the recorded list nor the list of exemptions, each with its reason; behaviour tests cover the recorded ones. Background writers (deliveries, reconciliation, bootstrap) have their own tests.
- [A failing audit insert blocks work] → intended: an unrecorded change is worse. The insert is one row with no foreign keys.
- [Personal data (IP, email)] → admin only, retention, README.
- [Table growth] → retention, indexes for the two common reads; text search scans, acceptable at this size.
- [Someone with database access can edit entries] → out of scope, said in the README.

## Migration Plan

Additive migration. Rolling back leaves both tables unused; nothing is purged meanwhile.
