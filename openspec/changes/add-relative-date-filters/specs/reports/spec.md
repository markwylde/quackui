# Spec Delta

## ADDED Requirements

### Requirement: Report time zone
A report SHALL have a time zone for resolving periods, set by an editor in report properties. New reports SHALL default to the editor's browser zone; reports saved without one SHALL use UTC. Every viewer SHALL get the same dates regardless of their own zone. Reading, previews, Refresh Data and manual runs SHALL use it.

#### Scenario: Viewer in another zone
- **WHEN** a London report with a today filter is viewed from Tokyo
- **THEN** it uses today's date in London

### Requirement: Period filters in reports
Report and block filter editors SHALL offer "In period" for date fields, with a choice of period, N where needed, and a preview of the dates it means now. Report validation SHALL reject invalid periods. Filter summaries SHALL name the period, and Reading SHALL show the resolved dates and time zone.

#### Scenario: Last 30 days
- **WHEN** an editor adds "Order date in last 30 days" and a viewer opens the report the next day
- **THEN** the data covers the window ending that day, without any edit to the report

### Requirement: Period prompts
A prompt MAY use In period, with an optional default period. A viewer SHALL be able to answer with any relative period or a fixed date range. A relative answer SHALL stay relative in the page URL. Invalid period answers SHALL be ignored with a notice.

#### Scenario: Shared relative answer
- **WHEN** a viewer answers "previous month", shares the URL, and it is opened a month later
- **THEN** it shows the month before the date of opening

### Requirement: Consistent dates on screen
Blocks refreshed together SHALL use the same resolved dates. A report view SHALL never show blocks that resolved one period to different dates, however they were loaded, drilled or retried. When a new result would disagree, all loaded blocks SHALL be recalculated and replaced together. If that fails, the previous results and dates SHALL stay, with an error and a retry. The shown dates SHALL always be those of the data on screen.

#### Scenario: Open overnight
- **WHEN** a report loaded at 23:55 is still on screen at 00:05
- **THEN** it still states the earlier dates, and Refresh Data updates data and dates together

#### Scenario: Drill after midnight
- **WHEN** a viewer drills a block after midnight in a view loaded before it
- **THEN** every loaded block moves to the new dates together with the drilled block

#### Scenario: Recalculation fails
- **WHEN** that recalculation fails
- **THEN** the earlier results and dates remain, with an error and a retry

### Requirement: Period write protection
A client that does not declare support for relative dates SHALL not be able to save a report that uses them, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged. Reports without them SHALL save as before.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves a report that has a period filter
- **THEN** the save is refused with `unsupported_write_features` and the filter remains
