# Design

## Context

See proposal.md. Today:
- `ScheduleService.fire` enqueues a run from `report_schedules` with its answers.
- Change 1 provides `report_schedules.owner_id`, `report_runs.run_as` and runs that act as a user. Change 2 provides `canViewRunData(user, run)` (report view, model use, and admin or a caller access key equal to `report_runs.access_key`) and per-model row security. Change 3 records each SSO-linked user's last IdP-verified email.
- `RunService.execute` runs blocks, drops rows past `QUACKUI_RUN_MAX_MB` and finishes with one conditional update. pg-boss already runs the queues, and the deployment has one API instance.
- `QUACKUI_PUBLIC_URL` is optional; background jobs have no request to derive an origin from.
- There is no encryption key or outbound integration yet.
- `export-report-data` provides `ExportService.fromRun(runId, options, principal)`.

## Goals / Non-Goals

**Goals:**
- Fail closed: when in doubt about access or an outcome, send a link, or nothing.
- Delivery problems never affect runs.

**Non-Goals:**
- Rendering separate content per recipient ("bursting").
- Slack OAuth installation, interactive Slack apps, Teams or other channels.
- Several alerts per schedule, compound conditions, change-over-time comparisons, per-row alert state. Several schedules cover several alerts.
- Viewer self-subscription, quiet hours, message templates.
- Key rotation tooling.

## Decisions

### D1. Tables (migration: next free number)
- `delivery_destinations` (type, name, enabled, non-secret config, encrypted secrets, `revision`). Any edit, including disabling, bumps `revision`.
- `schedule_deliveries` (schedule, destination, targets, content options, note, failure notices, `revision`). Editing a delivery bumps its `revision`.
- `report_schedules`: add `alert jsonb`, `alert_state_key text`, `alert_last_known boolean`, `alert_blocked boolean`, `config_rev integer`.
- `report_runs`: add `delivery_plan jsonb` (deliveries with delivery and destination revisions, alert and `config_rev` as queued) and `alert_result jsonb`.
- `deliveries` (one per run and target, with trigger, sender and the revisions it was made under) and `delivery_attempts`, both cascading with the run.

`owner_id`, `run_as` and `access_key` belong to earlier changes and are not added here.

### D2. Secrets
`QUACKUI_SECRET_KEY` is 32 random bytes, base64. AES-256-GCM through WebCrypto with a random nonce, a version prefix, and the destination id and field name as associated data. It is optional at startup; if present but malformed, startup fails with a config error. Other changes needing stored secrets should reuse this key and helper.
- Webhook addresses are treated as secrets because they often embed tokens; the UI shows only the host.
- Alternative: generate and store a key beside the database. Rejected because a database backup would then carry its own key.
- Secrets must be re-entered when a change could send them somewhere new or less protected: SMTP host, port, username or a weaker TLS mode; the webhook address (which needs the signing secret again).

### D3. One authorization gate
`authorizeAttempt(delivery)` runs immediately before every attempt that sends anything, including links, files, inline rows, alert values and notices (destination tests excepted). It returns `data`, `link_only` or `cancel(reason)`:
1. The destination is enabled and its `revision` matches the delivery's. For schedule sends, the schedule delivery still exists at the same `revision`. The target is the one recorded. The recipient domain rule still passes.
2. The actor is still authorized. Scheduled results: `run_as` is active, can edit the report's schedules and passes `canViewRunData(run_as, run)`. On-demand: the sender is active, has folder edit and passes `canViewRunData(sender, run)`. Failure notices carry no run data and skip only this step, so an `owner_unavailable` failure can still be reported.
3. Recipient scope. A target is *eligible* when it is an email address matching an active user (case-insensitively, on the current account email), that user passes `canViewRunData`, and, if SSO-linked, the address also equals their last IdP-verified email.
   - An address matching any QuackUI account gets data only if eligible.
   - Model without row security: other addresses, Slack and webhooks get `data`.
   - Model with row security: every target that isn't eligible gets `link_only` for an unconditional send, and `cancel(recipient_not_eligible)` for an alert-triggered send or an alert notice, whose arrival alone would disclose the outcome.

"Restricted" means row security is enabled for the model at the time of the attempt, whatever its number of rules. Each email recipient gets a separate message. Editing or removing a delivery or destination also marks its pending rows `cancelled` in the same transaction; the revision check covers jobs already picked up. A send already in flight can't be recalled.

### D4. Flow
1. `fire` applies change 1's owner rule: the owner (last saver) must be active and able to edit the report's schedules, at fire and again at execution, else the run is `failed` with `owner_unavailable`. It stores `delivery_plan` with the run.
2. During `runBlocks`, the alert is evaluated from the in-memory `QueryResult` before any row dropping.
3. In the same transaction as the final status update, alert state is updated and `deliveries` rows are created and queued (outbox), so a restart neither loses nor duplicates the decision. Reconcile paths that fail runs create failure notices the same way. A problem creating or queueing them is contained in a savepoint: the run's status stands, and reconciliation gives a pending row without a job a new one. Retention keeps a run until nothing of its is pending.
4. If the run's `config_rev` no longer matches the schedule's, the run writes no alert state and queues no alert-triggered send or alert notice. A delivery whose revision has moved on is not queued.
5. The `reports.deliver` queue sends. Each attempt passes D3, then builds the message.

**Alert state.** `alert_state_key` hashes the owner, the run's access key, the report revision, the alert and the schedule's answers. When a run's key differs from the stored one, there is no last known outcome and no outstanding notice, so state never carries across owners, row scopes or definitions. `alert_blocked` is set when an evaluation notice is queued and cleared by a true or false outcome.

**Alert input.** The measure must be one the block shows: a `blockFields(block)` entry that is a numeric measure in `fieldIndex(model)`, which covers legacy chart fields and `bindings`; sort-only fields don't count. The evaluator reads the main query result, not drawn output: all table rows; all chart rows whatever the renderer omits; crosstab cells within the block's Max rows (applied as `pivot` does) including columns past the display cap. If Max rows or an engine limit may have cut rows, the data is incomplete. The task checks that a cut by a table's or chart's SQL limit sets `truncated`.

### D5. Export for delivery
Files are generated at send time with `ExportService.fromRun`, as `run_as` for scheduled sends and as the sender for on-demand sends. They are cached in memory per run, principal and format for the targets of one send; the cache never skips D3. Retries regenerate from the snapshot, so nothing is stored. If row snapshots were dropped, the export notices say so.

### D6. Retries
Five attempts, waiting about 1 min, 5 min, 30 min and 2 h, via pg-boss delayed jobs scheduled by the worker. Temporary: network errors, timeouts, HTTP 408, 429 (honouring `Retry-After` up to 2 h) and 5xx, SMTP 4xx, renderer unavailable (after the last attempt, send link-only with the omission). Permanent: other HTTP 4xx, SMTP 5xx, authentication, blocked address. A manual retry needs the same permission as sending and goes through D3 again. A crash between send and record can resend; webhooks carry a stable id for deduplication.

### D7. Senders
- SMTP: a maintained library (nodemailer, if task 3.1 confirms it on Bun). TLS modes: implicit TLS, required STARTTLS, or none (explicit choice with a warning, and not with a username or password). Certificates are verified. Private SMTP hosts are allowed because only admins set them. Test reports only a category (cannot connect, TLS, authentication, rejected, timeout), never a server banner.
- Slack: HTTPS to `slack.com`: `chat.postMessage`, and `files.getUploadURLExternal` / `files.completeUploadExternal` for files. An upload address must be `https:` with a hostname of `slack.com` or one ending `.slack.com`. Scopes: `chat:write`, `files:write`. Once the message is posted, a failure to share its files is recorded as an omission and said in a reply, never retried as a whole, so nothing is posted twice.
- Webhook: headers `X-QuackUI-Delivery`, `X-QuackUI-Timestamp`, `X-QuackUI-Signature: sha256=<hex of HMAC(secret, timestamp + "." + body)>`. The body is capped by `QUACKUI_DELIVERY_WEBHOOK_MAX_KB` (1024, at least 16 so that a message without data always fits).
- Slack and webhook requests share one guarded client: no redirects, the delivery timeout, responses read up to 256 KiB, and the network guard.
- Network guard: allow only globally routable unicast addresses. Everything in the IANA special-purpose registries is blocked, including `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`, multicast and reserved IPv4, `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, 6to4 `2002::/16`, Teredo `2001::/32`, and IPv4-mapped, IPv4-compatible and NAT64 forms. Resolve all addresses, reject if any is blocked, then connect to a checked address while keeping the original host for TLS verification and `Host`. Task 3.3 confirms how to pin on Bun (`node:https` with a custom lookup, or a socket); plain `fetch` after a separate check is not acceptable. Outbound proxies are not used.
- `QUACKUI_DELIVERY_ALLOWED_HOSTS` is the comma-separated exact-host exception list for webhooks. It permits private addresses only. HTTPS and certificate verification stay mandatory; an internal CA is added to the API container's trust store. Tests use a test CA.

### D8. Settings and API
`QUACKUI_DELIVERY_CONCURRENCY` (2), `QUACKUI_DELIVERY_TIMEOUT_S` (30), `QUACKUI_DELIVERY_MAX_ATTACHMENT_MB` (10, total per message). At most 50 recipients per delivery.
- `/api/destinations` (admin; a names-only list for editors), `/api/destinations/:id/test`.
- Deliveries and alert are part of the schedule request and response. Omitting them in an update keeps them, so older clients don't erase them; such an update still changes the owner and the same permission checks apply.
- `/api/runs/:id/deliveries` (list, send), `/api/deliveries/:id/retry`. All three need the editor role (otherwise 403 before any lookup), then a run the caller can see (otherwise 404), folder edit and `canViewRunData` (otherwise 403).
- Alert results, in the run detail and as the Schedules tab's last outcome, are returned only to callers passing `canViewRunData` for that run.


### D9. Period dates (from add-relative-date-filters)
Moved here from `add-relative-date-filters` (D7), which shipped before this change. It already provides `in_period`, `QuerySpec.timeZone`, the internal `asOf`, `resultMeta.resolvedPeriods` and the run columns `period_zone`, `as_of` and `resolved_periods`.

A live export takes one `asOf` for all its queries. The request may include the dates the screen shows, only for comparison: if they differ the export carries a notice. Client dates are never used to query. XLSX's information sheet and the PDF header list periods, zone and dates. Run export and run PDF use recorded dates (passed in the renderer payload), and Print uses the dates on screen. Delivered files come from the run. Data-carrying messages state the dates; link-only messages don't, because periods can be prompt answers. A moving period doesn't reset an `on_change` alert's last known outcome.

## Risks / Trade-offs

- [Editors can send data to any address on an unrestricted model] → optional recipient domain list; history records who configured and sent.
- [On restricted models, Slack, webhooks and outside addresses never receive alerts] → the schedule dialog says so and delivery history records why.
- [Saving a report re-arms its `on_change` alerts, so a still-true alert sends again] → documented behaviour, safer than suppressing a changed definition.
- [The owner's access shapes what others see on unrestricted models] → saving a schedule transfers ownership, and the dialog says so.
- [Losing the secret key makes destinations unusable] → clear error; admins re-enter secrets.
- [`on_change` treats an empty complete result as false, so a data gap can re-fire an alert] → documented behaviour.
- [Access keys can treat equivalent but differently written filters as unequal] → less is sent, the safe side.

## Migration Plan

Apply changes 1–4 first. The migration is additive. Existing schedules have no deliveries, so nothing is sent after upgrade. Rollback: disable destinations; migrations are forward-only.
