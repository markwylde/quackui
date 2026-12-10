# report-delivery Specification

## Purpose

Sends report results and notices to people and systems by email, Slack and webhook, without giving any recipient data they are not allowed to see.

## Requirements

### Requirement: Delivery destinations
Admins SHALL be able to add, edit, test, disable and delete destinations of three types: Email (SMTP server, port, TLS mode, optional credentials, sender address and an optional allowed recipient domain list), Slack (bot token) and Webhook (address and signing secret). Only admins SHALL manage them. Editors SHALL see only their names, types and whether they are enabled.

#### Scenario: Test a destination
- **WHEN** an admin tests an email destination with a recipient address
- **THEN** a test message with no report data is sent and success or a failure category is shown, without raw server replies

#### Scenario: Credentials without TLS
- **WHEN** an admin saves an email destination with a password and TLS turned off
- **THEN** the save is refused

#### Scenario: Editor lists destinations
- **WHEN** an editor adds a delivery
- **THEN** they can choose an enabled destination by name but can't read its address, server or credentials

#### Scenario: Delete a destination in use
- **WHEN** an admin deletes a destination that schedules use
- **THEN** the deletion is refused naming how many schedules use it; disabling it remains possible

### Requirement: Destination secrets
SMTP passwords, Slack tokens, webhook addresses and signing secrets SHALL be encrypted at rest with a configured key, SHALL never be returned by any API or screen, and SHALL never appear in logs, errors or delivery history. Editing a destination without entering a secret SHALL keep it. Changing the server, port, username or webhook address, or weakening TLS, SHALL require entering the secrets again. Without a valid key, destinations SHALL NOT be saved or used.

#### Scenario: Read back
- **WHEN** an admin opens a saved Slack destination
- **THEN** it shows that a token is set, not the token

#### Scenario: Redirected credentials
- **WHEN** an admin changes an email destination's server without re-entering the password
- **THEN** the save is refused

#### Scenario: TLS weakened
- **WHEN** an admin changes an email destination from implicit TLS to a weaker mode without re-entering the password
- **THEN** the save is refused

#### Scenario: Missing or wrong key
- **WHEN** the key is absent, or can't decrypt a stored secret
- **THEN** delivery fails with a configuration error that names the setting, and the rest of QuackUI works

### Requirement: Schedule deliveries
A schedule SHALL have zero to ten deliveries. Each names a destination, its targets (email recipients, or a Slack channel; a webhook has none), content, an optional note, and whether to send failure notices. Those who can edit the schedule SHALL manage them. A delivery needs a configured public address, valid targets, and recipients within the destination's allowed domains.

#### Scenario: Email with files
- **WHEN** an editor adds a delivery with two recipients, a PDF and an XLSX, and the schedule's run succeeds
- **THEN** each recipient gets an email with a link to the run and, where data is allowed to them, both files

#### Scenario: Domain not allowed
- **WHEN** an editor adds `someone@other.example` and the destination allows only `corp.example`
- **THEN** the save is refused naming the address

#### Scenario: No public address
- **WHEN** an editor adds a delivery while no public address is configured
- **THEN** the save is refused naming the setting

### Requirement: Delivery content choices
Email and Slack content SHALL be any of: the report as PDF, the report as XLSX, and CSV files of up to ten chosen blocks. Webhook content SHALL be, optionally, the result rows of up to ten chosen blocks.

#### Scenario: Block CSV
- **WHEN** an editor selects CSV for one table block
- **THEN** an eligible recipient gets that block's CSV with the link

### Requirement: Content uses the schedule owner's access
Scheduled runs, alerts and delivered content SHALL be computed with the access and row restrictions of the schedule's owner, who is its last saver, or the user it was transferred to when its owner was deleted. Saving deliveries or an alert SHALL count as saving the schedule. An owner who is disabled, deleted or unable to edit the report's schedules, when the turn fires or the run executes, SHALL fail the run with `owner_unavailable`.

#### Scenario: Another editor changes recipients
- **WHEN** a second editor adds a recipient to a schedule
- **THEN** the second editor is told they will become the owner, and later runs use their access

#### Scenario: Owner disabled
- **WHEN** a schedule fires after its owner is disabled
- **THEN** a failed run with `owner_unavailable` is recorded, no data is sent and opted-in deliveries get a failure notice

#### Scenario: Owner deleted
- **WHEN** a schedule's owner is deleted and the schedule transferred to another editor
- **THEN** later runs use the new owner's access

### Requirement: Every attempt is authorized again
Before each attempt, the sender or schedule owner SHALL still be active, hold the permission to send, and be allowed to read the run's results. The destination SHALL be enabled and neither it nor the schedule delivery changed since the send was created. Editing or removing either SHALL cancel unsent attempts. An attempt that fails these checks SHALL be cancelled with the reason. Failure notices, which hold no run data, need no owner check.

#### Scenario: Recipient removed during retries
- **WHEN** an editor removes a recipient while a retry to them is pending
- **THEN** nothing more is sent to that address

#### Scenario: Owner loses access during retries
- **WHEN** the owner is disabled or loses access to the report after a first failed attempt
- **THEN** the retry is cancelled, including a webhook carrying only inline rows or alert values

### Requirement: Recipient data protection
An email address matching a QuackUI account SHALL get result data only when that account is active and allowed to read the run's results. On a model without row security and without fields that read a protected column, other addresses, Slack and webhooks SHALL be allowed to get data. On a model with either, even with no row rules, data SHALL go only to eligible users: such an account whose current email is the delivery address and, if linked to SSO, also the email last verified by the identity provider.

#### Scenario: Matching and non-matching recipients
- **WHEN** content computed with "Country = UK" on a secured model is sent unconditionally to a user restricted to UK, a user restricted to France and an outside address
- **THEN** only the first gets files; the other two get a link only

#### Scenario: Reassigned address
- **WHEN** an SSO user's account email differs from the email their identity provider last verified, and a secured delivery targets the account email
- **THEN** no data is sent to it

#### Scenario: Account without access
- **WHEN** a delivery on an unsecured model targets a user who can no longer view the report
- **THEN** they get a link only

#### Scenario: Slack and webhook
- **WHEN** a schedule with no alert on a secured model delivers to Slack and a webhook with files and data selected
- **THEN** both receive a link only, and the delivery history says why

#### Scenario: Enabled with no rules
- **WHEN** row security is enabled with no rules and an admin's run is delivered to an outside address
- **THEN** no data is sent

#### Scenario: Rules changed after the run
- **WHEN** access changes between a run and a retry so that a recipient may no longer read the run's results
- **THEN** the retry carries no data

#### Scenario: Protected columns
- **WHEN** a full-access owner's schedule on a model with a field on a protected column delivers files to a webhook, an outside address and an account with the same column access
- **THEN** only the account gets files, and the others get a link only

### Requirement: Restricted alerts reach only eligible users
On a model with row security or with fields that read a protected column, a delivery triggered by an alert, and any notice that an alert couldn't be evaluated, SHALL be sent only to eligible users. Every other target SHALL receive nothing, and the history SHALL record why.

#### Scenario: Alert to a webhook
- **WHEN** an alert fires on a secured model whose deliveries are a webhook and an eligible user
- **THEN** only the user receives a message; the webhook receives no request

### Requirement: Link-only messages and links
A link-only message SHALL contain no result data: no files, values, row counts, prompt answers, alert condition or alert outcome, error text or SQL. It MAY name the report, schedule and time, and include the delivery's note. Every link SHALL require sign-in and apply the viewer's own access when opened. A link SHALL grant nothing by itself.

#### Scenario: Forwarded link
- **WHEN** someone who may not view the run opens a delivered link
- **THEN** they are asked to sign in and are then refused the data

### Requirement: When scheduled deliveries send
A schedule's deliveries SHALL send after its run succeeds or is partly failed, subject to its alert. A partly failed run's message SHALL say it is incomplete. A failed run SHALL send no data; deliveries with failure notices on SHALL get a link-only notice. Cancelled and skipped runs SHALL send nothing. A manual run SHALL send nothing automatically, including Run now.

#### Scenario: Partial run
- **WHEN** one block of a scheduled run fails
- **THEN** the message says which block is missing and the files mark it

#### Scenario: Failed run
- **WHEN** a scheduled run fails
- **THEN** no files are sent, and opted-in deliveries get a failure notice

### Requirement: Send a run on demand
Editors and admins with edit on the report's folder who may read a succeeded or partly failed run's results SHALL be able to send it to an enabled destination, choosing targets and content as for a schedule delivery. Files SHALL be produced with the sender's access, and recipient data protection SHALL apply. No alert is evaluated.

#### Scenario: Send from the run document
- **WHEN** an editor chooses Send on a succeeded run and sends it to a Slack channel with a PDF
- **THEN** the channel receives the file if the model has no row security, and a link only if it has, and the history records who sent it

#### Scenario: Viewer
- **WHEN** a viewer calls the send API with any run id
- **THEN** the API answers 403

#### Scenario: View-only folder access
- **WHEN** an editor with only view on the report's folder calls send, retry or delivery history
- **THEN** the API answers 403

#### Scenario: Results not readable
- **WHEN** an editor with folder edit whose row filter differs from the run's tries to send it or read its delivery history
- **THEN** the API answers 403 and nothing is sent or disclosed

#### Scenario: Hidden run
- **WHEN** an editor names a run of a report they can't see
- **THEN** the API answers 404

### Requirement: Message content and limits
Files SHALL come from the run's snapshot through report export, with its completeness notices repeated in any message that carries data. A file over the destination or attachment size limit, or that can't be produced, SHALL be left out; the message SHALL then still send with a link and say a file was left out. User-supplied text SHALL not be able to add email headers, recipients, markup or Slack mentions.

#### Scenario: Too large
- **WHEN** the XLSX exceeds the attachment limit
- **THEN** the message sends with the link and a note, and history records the omission

#### Scenario: Injection attempt
- **WHEN** a report name contains a line break followed by `Bcc:` or `<!channel>`
- **THEN** no recipient is added and no one is mentioned

### Requirement: Slack delivery
A Slack delivery SHALL post to the chosen channel using the destination's bot token, uploading any allowed files to that channel. Slack's refusals, such as the bot not being in the channel or lacking permission, SHALL be reported with a reason the admin or editor can act on.

#### Scenario: Bot not in channel
- **WHEN** Slack refuses because the bot isn't a member
- **THEN** the delivery fails without retrying and says to invite the bot

### Requirement: Webhook body
A webhook body SHALL be JSON with `version` 1, `event` (`report.delivery`, `run.failed`, `run.attention` or `test`), `deliveryId`, `report` {id, name}, `schedule` {id, name} or null, `run` {id, finishedAt} or null for tests, and `link`. Only a body allowed to carry data SHALL add `status`, `alert` {condition, matchCount, matches} and `blocks` [{id, title, columns, rows, incomplete}], within a size limit, listing what was omitted.

#### Scenario: Link-only body
- **WHEN** a webhook gets a link-only message
- **THEN** the body has event `report.delivery` and no `status`, `alert` or `blocks`

### Requirement: Webhook delivery
A webhook delivery SHALL POST that body. Each request SHALL carry a timestamp and an HMAC-SHA256 signature over the timestamp and body made with the signing secret. Any 2xx response is success.

#### Scenario: Verify a request
- **WHEN** a receiver computes the HMAC of the timestamp and raw body with the secret
- **THEN** it equals the signature header

#### Scenario: Retry identity
- **WHEN** a webhook is retried
- **THEN** it carries the same delivery id with a fresh timestamp and signature

### Requirement: Webhook network protection
Webhooks SHALL use HTTPS with certificate verification, and SHALL connect only to globally routable addresses unless the host is on a deployment-configured allowlist, which relaxes only the address rule. The address checked SHALL be the one connected to. Redirects SHALL NOT be followed. Time and response size SHALL be limited, and response bodies SHALL NOT be shown or stored.

#### Scenario: Cloud metadata address
- **WHEN** a webhook resolves to `169.254.169.254`
- **THEN** no connection is made and the delivery fails as blocked

#### Scenario: DNS rebinding
- **WHEN** a host resolves to a public address when checked and a private one afterwards
- **THEN** the private address is never connected to

#### Scenario: Redirect
- **WHEN** a webhook answers with a redirect
- **THEN** it is not followed and the delivery fails

#### Scenario: Allowed internal receiver
- **WHEN** the deployment allowlists an internal host
- **THEN** a webhook to it is sent over verified HTTPS, still signed

#### Scenario: Plain HTTP to an allowed host
- **WHEN** an admin saves an `http://` webhook address for an allowlisted host
- **THEN** it is refused

#### Scenario: Slack redirect
- **WHEN** a Slack request or upload is redirected, or the upload address is not an HTTPS `slack.com` or `*.slack.com` host
- **THEN** it is not followed or used, and the token is sent nowhere else

### Requirement: Retries
Delivery SHALL be queued separately from runs, so a delivery problem never changes a run's status. Temporary failures SHALL be retried with increasing delays up to a limit; permanent failures SHALL NOT be retried. Delivery is at least once. Pending deliveries SHALL survive an API restart. Those who may send a run SHALL be able to retry its failed deliveries, subject to the same checks as any attempt.

#### Scenario: Temporary outage
- **WHEN** the SMTP server is unreachable for two attempts and then works
- **THEN** the third attempt delivers, all three are recorded and the run stays succeeded

#### Scenario: Rejected recipient
- **WHEN** one of three recipients is permanently rejected
- **THEN** the other two are delivered once and only the rejected one is marked failed

### Requirement: Delivery history
Each delivery SHALL record per target its destination, trigger, sender or schedule, whether it carried data or was link-only and why, omitted files, each attempt's time and safe error, and a status of `pending`, `delivered`, `failed`, `cancelled` or `not_sent` with a reason. Only those who may send the run SHALL read it, in the run document or by API. History SHALL be deleted with its run.

#### Scenario: Inspect a failure
- **WHEN** an editor opens a run with a failed delivery
- **THEN** they see the target, attempts and reason, without any secret

### Requirement: Period dates in deliveries (from add-relative-date-filters)
A message allowed to carry result data SHALL state the run's resolved period dates and time zone. A link-only message SHALL NOT state periods or dates. A period moving between runs SHALL NOT by itself reset an on-change alert's last known outcome.

#### Scenario: Monthly delivery
- **WHEN** a scheduled "previous month" report is delivered to a recipient allowed to receive data
- **THEN** the message states that month's dates and zone, and the files hold that period

#### Scenario: Link only
- **WHEN** a recipient gets a link-only message for the same run
- **THEN** it names no period or date range

### Requirement: Tabbed reports in deliveries
Delivered files SHALL hold tabs, sections, text and images as run export does, under the same recipient protection. A link-only message SHALL carry no tab content, section value, text or image.

#### Scenario: Restricted recipient
- **WHEN** a sectioned report on a row-secured model goes to a recipient allowed only a link
- **THEN** the message names no section value and attaches nothing

### Requirement: Account email destination
Admins SHALL be able to choose at most one email destination to send account email, such as password reset links, and to stop using it. Choosing another SHALL replace it. The choice SHALL NOT change or cancel deliveries, and only admins SHALL see or make it. Editing the destination SHALL keep the choice; disabling or deleting it SHALL stop account email.

#### Scenario: Choose
- **WHEN** an admin chooses an email destination for account email while another is chosen
- **THEN** only the new one is chosen, and pending deliveries of both are unaffected

#### Scenario: Chosen at once
- **WHEN** two admins choose different destinations at the same time
- **THEN** exactly one is chosen

#### Scenario: Not email
- **WHEN** an admin chooses a Slack or webhook destination
- **THEN** the request is refused

#### Scenario: Edited
- **WHEN** an admin edits the chosen destination
- **THEN** it is still chosen

#### Scenario: Disabled
- **WHEN** the chosen destination is disabled
- **THEN** account email stops until it is enabled again

#### Scenario: Editor
- **WHEN** an editor lists destinations
- **THEN** they can't see which one sends account email

### Requirement: Folded charts in deliveries
Rows a delivery shows from a chart's result SHALL include its "Other" rows, with "Other" in the folded field, and combining categories or series into "Other" SHALL NOT be reported as incomplete data.

#### Scenario: Top 10 products delivered
- **WHEN** a scheduled run delivers a bar chart with Max categories 10 over 50 products
- **THEN** the message's rows are the 10 products and a row reading "Other" with the other 40 combined, with no incomplete-data notice
