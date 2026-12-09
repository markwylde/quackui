# query-monitoring Specification

## Purpose

Lets admins see which reports and models use the most query time, which queries fail, what is waiting and running now, and stop a query that should not keep running.

## Requirements

### Requirement: Recorded query executions
The system SHALL record each query that gets past admission to the query engine, from when it starts waiting for a query slot until it ends. A record SHALL hold its model, its report when known, its origin, its status, the time it waited for a slot, its total duration from the start of waiting, its row count, and its error code and message when it did not succeed.

#### Scenario: Query from a report
- **WHEN** a viewer opens Sales overview and its table's query takes 3 seconds
- **THEN** a record holds the model, Sales overview, origin `app`, status `ok`, a duration of about 3 seconds and the row count

#### Scenario: API token query
- **WHEN** an API token runs a query on a model
- **THEN** its record has origin `api`

### Requirement: Recorded SQL
A record SHALL hold the SQL shown to the caller, truncated to 8 KiB. Query parameters, results, row rule values and who ran the query SHALL NOT be recorded.

#### Scenario: Nothing about the user
- **WHEN** a user with a row rule runs a query
- **THEN** its record holds neither the user, the parameters nor the rule's values

#### Scenario: Long SQL
- **WHEN** a query's SQL is 20 KiB long
- **THEN** its record holds the first 8 KiB of it

### Requirement: Queries that are not recorded
Results served from the cache, SQL previews, and queries refused before they wait for a slot SHALL NOT be recorded. Refusals before waiting include an invalid spec, a model that can't run (`model_needs_review`, `source_not_ready`) and 503 `busy`.

#### Scenario: Cached result
- **WHEN** the same query runs again and is served from the cache
- **THEN** no new record is added

#### Scenario: Queue full
- **WHEN** a query is refused with 503 `busy`
- **THEN** no record is added

#### Scenario: Invalid spec
- **WHEN** a query names a field the model doesn't have
- **THEN** no record is added

### Requirement: Query origins
A record's origin SHALL be `app` for a signed-in session, `api` for an API token, `run` for a report run, `export` for a live report export, `share` for a share link view and `embed` for an embedded view.

#### Scenario: Live export
- **WHEN** an editor exports Sales overview with live data
- **THEN** the export's queries are recorded with origin `export` and Sales overview

#### Scenario: Share link
- **WHEN** a visitor opens a share link of Sales overview
- **THEN** its queries are recorded with origin `share` and Sales overview

#### Scenario: Embed
- **WHEN** an embedding app shows Sales overview
- **THEN** its queries are recorded with origin `embed` and Sales overview

### Requirement: Query statuses
A record SHALL be `waiting` until the query gets a slot, then `running`. It SHALL end as `ok`, `failed` (with the error code the caller received), `timeout` (it hit a query, batch or export deadline), `cancelled` (its caller went away or cancelled), `admin_cancelled` (an admin cancelled it) or `lost` (the instance running it stopped before it ended).

#### Scenario: Timeout
- **WHEN** a query runs longer than the query timeout
- **THEN** its record ends as `timeout`

#### Scenario: Out of memory
- **WHEN** a query reaches its memory limit
- **THEN** its record ends as `failed` with code `query_out_of_memory` and the message the caller received

#### Scenario: Caller closes the tab
- **WHEN** a browser closes while its query runs
- **THEN** the record ends as `cancelled`

### Requirement: Lost queries
A record still waiting or running when the query timeout plus one minute has passed since it started waiting SHALL no longer be listed or counted as active, and SHALL be ended as `lost`, with no duration, within two minutes after that.

#### Scenario: Instance stops
- **WHEN** an API instance stops while one of its queries is recorded as running, and the query timeout plus a minute passes
- **THEN** the record is no longer active, and soon after ends as `lost`

### Requirement: Recording does not affect queries
Recording SHALL NOT fail, delay or change the query it records. A failure to write a record SHALL be logged and otherwise ignored. Records still being written when an instance shuts down gracefully SHALL be written first.

#### Scenario: Database write fails
- **WHEN** writing a query's record fails
- **THEN** the query still returns its result and the failure is logged

### Requirement: Attribution to reports
Queries of a report run, a live report export, a share link and an embed SHALL be attributed to their report. A query or query batch request MAY name a report; when it does, the report SHALL exist, use the request's model and be viewable by the caller, otherwise the request SHALL be answered 404 and run nothing. The app SHALL name the report for every query it runs for a report. Queries without a report SHALL be attributed to their model only.

#### Scenario: Report interaction
- **WHEN** a viewer opens Sales overview, changes a prompt, picks a filter value and drills through
- **THEN** each of those queries' records names Sales overview

#### Scenario: Report of another model
- **WHEN** a batch for model A names a report on model B
- **THEN** the answer is 404 and no query runs

#### Scenario: Hidden report
- **WHEN** an editor's query names a report in a colleague's My reports
- **THEN** the answer is 404 and no query runs

#### Scenario: Scheduled run
- **WHEN** a scheduled run of Sales overview runs its blocks' queries
- **THEN** their records name Sales overview with origin `run`

### Requirement: Retention
Records SHALL be deleted 30 days after they ended. Deleting a model SHALL delete its records; deleting a report SHALL keep its records with no report.

#### Scenario: Old record
- **WHEN** the hourly clean-up runs and a record ended 31 days ago
- **THEN** the record is deleted

#### Scenario: Report deleted
- **WHEN** Sales overview is deleted
- **THEN** its queries stay in the model's totals and are listed with no report

#### Scenario: Model deleted
- **WHEN** a model is deleted
- **THEN** its records are deleted

### Requirement: Query monitoring is admin only
Only admins SHALL read query records and status or cancel queries, and only from a signed-in session, not with an API token. Cancelling SHALL refuse cross-origin requests.

#### Scenario: Editor asks
- **WHEN** an editor requests active queries
- **THEN** the response is 403

#### Scenario: Signed out
- **WHEN** a request without a session asks for query status
- **THEN** the response is 401

#### Scenario: API token
- **WHEN** an admin's API token asks for the slowest queries
- **THEN** the response is 403

#### Scenario: Cross-origin cancel
- **WHEN** a cancel comes from another origin
- **THEN** it is refused and nothing is cancelled

### Requirement: Query status
The system SHALL report the query slot limit and the queries running and waiting on the instance answering, with its waiting limit, and the queries recorded as waiting and running across all instances. It SHALL also report report runs queued and running, and the result cache's state: whether it is on, its TTL, entry count, total size and size cap, the hits of its current entries and its expired entries not yet purged.

#### Scenario: Busy instance
- **WHEN** four queries run and two wait on an instance with four slots and a waiting line of 32, and an admin asks that instance for status
- **THEN** it reports 4 of 4 slots running and 2 of 32 waiting

#### Scenario: Cache off
- **WHEN** the cache TTL is 0
- **THEN** the status says the cache is off

### Requirement: Active queries
The system SHALL list active queries (waiting or running), oldest first, at most 500, each with its time, model, report, origin, status, time waited and time elapsed so far, measured by the database.

#### Scenario: Waiting and running
- **WHEN** one query runs and another waits for a slot
- **THEN** both are listed, the older first, with their statuses

### Requirement: Slowest and failing queries
The system SHALL list, for a window of 24 hours, 7 days or 30 days (default 7 days), the slowest queries that ended in it, longest first, and the failing queries (`failed`, `timeout` or `lost`) that ended in it, newest first, at most 200 each. Lost queries SHALL NOT be listed as slowest. Each SHALL show its time, model, report, origin, status, wait, duration, rows, error and SQL.

#### Scenario: Slowest this week
- **WHEN** an admin lists the slowest queries for 7 days
- **THEN** the longest query that ended in the last 7 days is first

#### Scenario: Failing
- **WHEN** a query timed out an hour ago and another succeeded
- **THEN** the failing list for 24 hours holds the timeout and not the success

#### Scenario: Bad window
- **WHEN** an admin asks for a 5-day window
- **THEN** the response is 400

### Requirement: Query time by report and model
The system SHALL rank reports, and separately models, by total query time of records that ended in a window of 24 hours, 7 days or 30 days. Each row SHALL give its number of queries, total, average and longest duration, failures (`failed`, `timeout` or `lost`) and when it last ran a query. Only reports and models with a record in the window SHALL be listed; queries without a report SHALL be grouped as one row with no report.

#### Scenario: Heaviest report
- **WHEN** Sales overview's queries took 40 seconds in all this week and Costs' 10 seconds
- **THEN** the report ranking for 7 days lists Sales overview first with 40 seconds

#### Scenario: Unattributed queries
- **WHEN** API token queries without a report ran this week
- **THEN** the report ranking has a row with no report holding them

#### Scenario: Only lost queries
- **WHEN** a report's only query in the window was lost
- **THEN** it is ranked with a total of 0 and one failure, after reports with query time

### Requirement: Cancelling a query
An admin SHALL be able to cancel a waiting or running query on any API instance. A waiting query SHALL leave the queue; a running one SHALL be stopped as when it times out, and its record SHALL end as `admin_cancelled`. A cancel SHALL take effect within 5 seconds, except that a query over a Postgres source that ignores the cancel SHALL be stopped within the Postgres cancel grace already used for timeouts.

#### Scenario: Cancel a long query
- **WHEN** an admin cancels a query that has run for 2 minutes
- **THEN** within 5 seconds it stops, its slot is free and its record is `admin_cancelled`

#### Scenario: Cancel a waiting query
- **WHEN** an admin cancels a query waiting for a slot
- **THEN** it leaves the queue and never runs

#### Scenario: Cancel on another instance
- **WHEN** an admin's request reaches instance A and the query runs on instance B
- **THEN** instance B stops the query within 5 seconds

### Requirement: Cancel answers
Cancelling a query whose cancel is already requested SHALL succeed without change. Cancelling a query that already ended SHALL answer 409 `query_finished`; an unknown query SHALL answer 404.

#### Scenario: Unknown query
- **WHEN** an admin cancels a query id that was never recorded
- **THEN** the response is 404

#### Scenario: Already finished
- **WHEN** an admin cancels a query that has just ended
- **THEN** the response is 409 `query_finished`

#### Scenario: Cancelled twice
- **WHEN** an admin cancels a query twice before it stops
- **THEN** both succeed and it is cancelled once

### Requirement: What the caller sees after an admin cancel
A signed-in caller or API token waiting on a cancelled query SHALL receive 409 `query_cancelled` ("An admin cancelled the query"), and a query batch SHALL end with that error and run no further queries. A report run SHALL record that block as failed with that message and carry on with its next block. A live export SHALL fail with that error. A share link or embed view SHALL fail as its other unavailable views do.

#### Scenario: Viewer's refresh
- **WHEN** an admin cancels a query of a viewer's report refresh
- **THEN** the viewer sees "An admin cancelled the query" and the batch's remaining queries don't run

#### Scenario: Cancel during a run
- **WHEN** an admin cancels the query of a run's second block
- **THEN** that block fails with "An admin cancelled the query", the third block runs and the run ends partial

#### Scenario: Cancel during a share view
- **WHEN** an admin cancels a query of a share link view
- **THEN** the visitor sees the share link's unavailable message

### Requirement: Queries page
File › Queries at `/admin/queries` SHALL be admin only. It SHALL show the status, and switch between Active (the default), Slowest, Failing, Reports and Models. Slowest, Failing, Reports and Models SHALL offer the 24-hour, 7-day and 30-day windows. The list and window SHALL be kept in the address, leaving out a default; an unknown list or window SHALL fall back to the default.

#### Scenario: Find the heaviest report
- **WHEN** an admin opens File › Queries, chooses Reports and 30 days
- **THEN** the reports are listed by total query time and the address holds the list and window

### Requirement: Live view on the Queries page
The status SHALL refresh every 5 seconds while the page is shown, and so SHALL the Active list while it is chosen. Each active query SHALL have a Cancel button that asks for confirmation; if the query already ended, the page SHALL say so. Either way the list and status SHALL refresh.

#### Scenario: Cancel from the page
- **WHEN** an admin presses Cancel on an active query and confirms
- **THEN** the query is cancelled and leaves the active list

#### Scenario: Already ended
- **WHEN** an admin confirms Cancel on a query that has just ended
- **THEN** the page says the query already finished and refreshes the list

### Requirement: Query details and opening items
Selecting a query SHALL show its SQL, error and timings. Opening a report or model row SHALL open that report or model; the row with no report SHALL open nothing.

#### Scenario: Read the SQL
- **WHEN** an admin selects a slow query
- **THEN** its SQL and timings are shown

#### Scenario: Open a report
- **WHEN** an admin opens Sales overview's row in the Reports ranking
- **THEN** Sales overview opens
