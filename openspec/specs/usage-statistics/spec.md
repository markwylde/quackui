# usage-statistics Specification

## Purpose

Lets admins see which reports and models people use, how often and when last, so unused ones can be found, without recording who used them.

## Requirements

### Requirement: Report views
The system SHALL count one view of a report when a tab showing it is first shown in the app (Reading or Editing), when a share link of it is shown, and when an embed of it is shown. Refreshing data, answering prompts, switching back to a tab already shown, saving or exporting SHALL NOT count a view.

#### Scenario: Opened in the app
- **WHEN** a viewer opens Sales overview from File › Reports and then refreshes its data twice
- **THEN** Sales overview has one more view today

#### Scenario: Switching tabs
- **WHEN** a user with Sales overview and Costs open switches from Costs to Sales overview and back twice
- **THEN** each report has been counted once for the time its tab was first shown

#### Scenario: Tabs restored in the background
- **WHEN** a user reloads the app with three report tabs open and goes to File › Usage
- **THEN** no view is counted for tabs that were not shown

#### Scenario: Not authorised to edit
- **WHEN** a viewer opens a report's Editing address and sees the not-authorised message
- **THEN** no view is counted

#### Scenario: Share link shown
- **WHEN** a share link of Sales overview is shown to a visitor
- **THEN** Sales overview has one more view today

#### Scenario: Refused share link
- **WHEN** a share link view is refused for a wrong password, an expired link or an unavailable report
- **THEN** no view is counted

#### Scenario: Embed shown
- **WHEN** an embedding app shows Sales overview with a valid token
- **THEN** Sales overview has one more view today

#### Scenario: Refused embed
- **WHEN** an embed view is refused for an invalid or expired token, a report the app can't show, a rate limit or a changed report
- **THEN** no view is counted

### Requirement: Recording a view needs access
A request to record a view SHALL need a signed-in session with view access to the report. It SHALL answer 404, counting nothing, for a report the caller can't view or that doesn't exist, and SHALL refuse API tokens and cross-origin requests.

#### Scenario: Hidden report
- **WHEN** an editor records a view of a report in a colleague's My reports
- **THEN** the answer is 404 and the report's views are unchanged

#### Scenario: Signed out
- **WHEN** a request without a session records a view
- **THEN** the answer is 401

#### Scenario: API token
- **WHEN** an API token records a view
- **THEN** the answer is 403 and nothing is counted

### Requirement: Report runs
The system SHALL count one run of a report each time a manual or scheduled run of it is queued. Scheduled turns that are skipped or not queued because the owner can't run them, and refused run requests, SHALL NOT be counted.

#### Scenario: Manual and scheduled runs
- **WHEN** an editor runs a report once and its schedule runs it once
- **THEN** the report has two runs today

#### Scenario: Skipped turn
- **WHEN** a scheduled turn is skipped because the previous run is still going
- **THEN** no run is counted

#### Scenario: Owner can't run it
- **WHEN** a scheduled turn is not queued because its owner can no longer edit the report's schedules
- **THEN** no run is counted

#### Scenario: Refused run
- **WHEN** a manual run is refused because a required prompt has no answer
- **THEN** no run is counted

### Requirement: Model queries
The system SHALL count one query of a model for each query it answers with a result through the model query endpoints, whether asked in the app or with an API token, including each query of a batch that has a result. Refused or failed queries, SQL previews, runs, share link and embed views SHALL NOT count as queries.

#### Scenario: Batch with a failure
- **WHEN** a report document asks a model for three queries in one batch and one of them fails as invalid
- **THEN** the model has two more queries today

#### Scenario: Model hidden
- **WHEN** a query of a model the caller can't use answers 404
- **THEN** nothing is counted

#### Scenario: SQL preview
- **WHEN** an editor previews a query's SQL
- **THEN** nothing is counted

### Requirement: Last-used dates
The system SHALL keep, per report, when it was last viewed and last run, and per model, when it was last queried. A model's last use SHALL be the latest of its last query and its reports' last views and runs. A last-used time SHALL never move backwards.

#### Scenario: Model used through a report
- **WHEN** a report of the Sales model is viewed today and the model was last queried a week ago
- **THEN** the Sales model's last use is today

### Requirement: Usage is anonymous
Usage SHALL be stored as counts per report or model per UTC day, and last-used times. It SHALL NOT store who used an item, their IP, the share link, embedding app, prompt answers, queries or results.

#### Scenario: What is kept
- **WHEN** a viewer opens a report
- **THEN** only the report's view count for the day and its last-viewed time change

### Requirement: Recording never fails a request
Recording usage SHALL NOT change or delay the answer of the request it counts, and SHALL NOT undo the run, view or query it counts. When usage can't be stored, the request SHALL succeed as usual and the problem SHALL be logged.

#### Scenario: Database refuses the count
- **WHEN** storing a share link view's count fails
- **THEN** the visitor still sees the report and the failure is logged

#### Scenario: Run count fails
- **WHEN** storing a run's count fails
- **THEN** the run is still queued and runs

### Requirement: Usage retention
Day counts SHALL be kept for 400 days, counting today as day 0, and then deleted. Last-used times SHALL be kept until their report or model is deleted. Deleting a report or model SHALL delete its usage.

#### Scenario: Old counts
- **WHEN** a report's day counts are 401 days old and others 400 days old
- **THEN** the 401-day-old counts are deleted, the 400-day-old counts stay, and the report's last-viewed time stays

#### Scenario: Report deleted
- **WHEN** a report with usage is deleted
- **THEN** its day counts and last-used times are deleted

### Requirement: Usage since upgrade
The system SHALL record when usage recording began. On upgrade, run counts of the last 400 days and last-run times SHALL be filled from the queued runs still stored; views and queries SHALL start from zero.

#### Scenario: Upgrade with run history
- **WHEN** an instance with runs from the last 20 days is upgraded
- **THEN** those runs are counted on their days, and no views are counted before the upgrade

### Requirement: Usage access
Only admins SHALL read usage, and only from a signed-in session, not with an API token. Usage SHALL cover every report and model, including those in users' private folders and their subfolders.

#### Scenario: Editor or viewer asks
- **WHEN** an editor or a viewer requests report or model usage
- **THEN** the answer is 403

#### Scenario: Signed out
- **WHEN** a request without a session asks for usage
- **THEN** the answer is 401

#### Scenario: API token
- **WHEN** an admin's API token requests report usage
- **THEN** the answer is 403

#### Scenario: Private reports
- **WHEN** an editor has a report in a subfolder of their My reports
- **THEN** it is listed for admins with its folder

### Requirement: Usage window
Usage SHALL be read for a window of the last 7, 30, 90 or 365 UTC days, today included; 30 when none is given. Any other window SHALL be refused with 400. Each answer SHALL say the window's first day and when recording began.

#### Scenario: Thirty days
- **WHEN** an admin reads usage for 30 days
- **THEN** each report shows the views and runs of today and the 29 days before

#### Scenario: Bad window
- **WHEN** usage is requested for 12 days
- **THEN** the answer is 400

### Requirement: Unused items
A report SHALL be unused in a window when it has no views and no runs in it and was created before the window's first day (UTC). A model SHALL be unused when it has no queries in the window, none of its reports was viewed or run in it, and it was created before the window's first day.

#### Scenario: Old report nobody opens
- **WHEN** a report created last year has no views or runs in the last 90 days
- **THEN** it is unused for the 90-day window

#### Scenario: New report
- **WHEN** a report created on the window's first day has no views
- **THEN** it is not unused

#### Scenario: Model only used through reports
- **WHEN** a model has no queries but one of its reports was run this week
- **THEN** the model is not unused for the 7-day window

#### Scenario: Old model nobody uses
- **WHEN** a model created last year has no queries and its reports have no views or runs in 30 days
- **THEN** it is unused for the 30-day window

### Requirement: Usage page
Admins SHALL have a File › Usage page with Reports and Models lists for the chosen window. Reports show name, folder, model, views, runs, last viewed and last run; models show name, reports, views and runs of its reports, queries and last used. Unused items SHALL be marked, with an option to show only them. The window, list and that option SHALL be kept in the address.

#### Scenario: Find unused reports
- **WHEN** an admin opens File › Usage, picks 90 days and shows only unused reports
- **THEN** only reports with no views or runs in 90 days, created before then, are listed, each marked Unused

#### Scenario: Open an item
- **WHEN** an admin double-clicks or presses Enter on a report or a model in the list
- **THEN** it opens as a document

#### Scenario: Recording began recently
- **WHEN** usage recording began 10 days ago and the admin picks 30 days
- **THEN** the page says views and queries are counted only since that date

#### Scenario: Recording began long ago
- **WHEN** usage recording began before the window's first day
- **THEN** no such notice is shown

### Requirement: Usage list order and search
The Usage lists SHALL be sortable by any column, with never-used dates sorting as oldest, and searchable by name. The default order SHALL be least recently used first.

#### Scenario: Default order
- **WHEN** an admin opens the Reports list
- **THEN** never-used reports come first, then the rest from least to most recently used

#### Scenario: Sort and search
- **WHEN** an admin types "sales" and sorts by views, highest first
- **THEN** only items whose name contains "sales" are listed, most viewed first
