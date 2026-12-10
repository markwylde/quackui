# report-export Specification

## Purpose

Lets people take report and run results out of QuackUI as files or on paper, with the same data and access rules as the view they came from.

## Requirements

### Requirement: Export access
A signed-in user SHALL be able to export or print exactly what they are allowed to view, and nothing more. Live export SHALL need report view and model use and apply the caller's row filter. Run export SHALL need the same permission as reading the run's results. A report or run the user can't see SHALL answer 404; a visible run whose results the user may not read SHALL answer 403.

#### Scenario: Viewer exports
- **WHEN** a viewer who can open a report exports it as XLSX
- **THEN** the file downloads with the data the viewer sees

#### Scenario: No access
- **WHEN** a user requests an export of a report or run they can't see
- **THEN** the API answers 404 and no query runs

#### Scenario: Run computed with other rows
- **WHEN** a non-admin whose row filter differs from a run's requests its export
- **THEN** the request is refused and no stored result is returned

#### Scenario: Limited rows
- **WHEN** a user whose rows are limited exports a report
- **THEN** the file holds only their rows, and an XLSX or PDF says the data is limited

### Requirement: Block export
Each table, crosstab, chart and KPI block with data SHALL offer export as CSV and as XLSX. A table SHALL export its columns in order with their header text, and a crosstab its pivoted grid with the totals it shows.

#### Scenario: Table as CSV
- **WHEN** a user exports a table titled "Sales by country" as CSV
- **THEN** a UTF-8 CSV downloads with one header row of the column headers and one row per result row, in the table's sort order

#### Scenario: Crosstab with totals
- **WHEN** a user exports a crosstab with row, column and grand totals
- **THEN** the file holds the grid with row and column headers and the engine-computed totals

#### Scenario: KPI as CSV
- **WHEN** a user exports a KPI block as CSV
- **THEN** the file holds one header row and one row with the KPI's values

### Requirement: Exported data is not limited by drawing
A chart of any type SHALL export the returned values of the fields it uses as a flat table. Display limits and drawing omissions, including a crosstab's displayed-column cap, SHALL NOT remove data. A category chart's "Other" rows SHALL be exported as rows whose folded field reads "Other". Data typed into chart settings SHALL NOT be exported. A chart this version can't read SHALL be reported as unavailable.

#### Scenario: Newer chart types
- **WHEN** a user exports a gauge or a combined bar and line chart
- **THEN** the file holds a column for each field the chart uses, with the returned rows

#### Scenario: Wide crosstab
- **WHEN** a crosstab has more column values than the viewer displays
- **THEN** the export holds every returned column

#### Scenario: Chart with hidden categories
- **WHEN** a column chart draws the first 100 of 140 categories and an "Other" column, and is exported
- **THEN** the file holds 101 rows: the 100 categories and a row whose category reads "Other" with the combined values of the other 40

#### Scenario: Split chart with Other on both fields
- **WHEN** a stacked column chart has an "Other" category and an "Other" channel and is exported as XLSX
- **THEN** the rows for them read "Other" as text in the category and channel cells, and every other cell keeps its type

#### Scenario: Sectioned chart with Other
- **WHEN** a chart on a tab sectioned by region in descending order is exported
- **THEN** each region's "Other" row reads "Other" in the category cell, and no named category reads "Other"

### Requirement: All rows, not the visible page
An export SHALL include every row the block's query returns, whatever the page size or scroll position. A block's Max rows SHALL still apply.

#### Scenario: Paged table
- **WHEN** a table with 1,000 returned rows paged at 250 is exported from page 2
- **THEN** the file holds all 1,000 rows

#### Scenario: Top N
- **WHEN** a table with Max rows 10 is exported
- **THEN** the file holds those 10 rows

### Requirement: Values in files
CSV files SHALL contain unformatted values: numbers with a period decimal separator and no grouping, dates in ISO 8601, booleans as `true` or `false`, and empty fields for no value. XLSX files SHALL store numbers, dates and booleans as typed cells, apply the effective format of each table column, crosstab field and chart field as a cell format, and never reduce stored precision. Numbers too large or precise to store exactly SHALL be stored as text.

#### Scenario: Formatted column
- **WHEN** a column shown with two decimals and thousands separators holds 1234567.891
- **THEN** the CSV field is `1234567.891` and the XLSX cell holds 1234567.891 displayed as `1,234,567.89`

#### Scenario: Large identifier
- **WHEN** a result holds the integer 9007199254740993
- **THEN** the exported value keeps every digit

### Requirement: Spreadsheet formula safety
No value, header, title or name in an export SHALL be interpreted as a formula. In CSV, a text field whose first character, ignoring leading spaces and other leading Unicode whitespace except tab, carriage return and line feed, is `=`, `+`, `-`, `@`, tab, carriage return or line feed, or a full-width form of those signs, SHALL be prefixed with an apostrophe and quoted. Values of numeric fields that are plain numbers, including large ones kept as exact text, SHALL not be prefixed.

#### Scenario: Malicious text value
- **WHEN** a dimension value is `=HYPERLINK("http://evil.example","x")` and is exported as CSV
- **THEN** the field begins with an apostrophe and is correctly quoted

#### Scenario: Negative number
- **WHEN** a measure value is -42
- **THEN** the CSV field is `-42`

#### Scenario: Large negative number
- **WHEN** a numeric field holds -9007199254740993
- **THEN** the CSV field is `-9007199254740993` with no apostrophe

### Requirement: XLSX holds no formulas
In XLSX, all text SHALL be stored as text cells, and the workbook SHALL hold no formulas or external links.

#### Scenario: XLSX text
- **WHEN** a dimension value or column header begins with `=`
- **THEN** the XLSX cell is a text cell showing that exact text

### Requirement: Whole-report export
A report SHALL export as XLSX with one sheet for each table, crosstab and chart block in reading order, plus an information sheet. Sheet names SHALL come from block titles, made valid and unique. The information sheet SHALL list the report name, the source (live or run), the time the data was produced, the prompt answers and filters applied, drill state, and each block's sheet or the reason it has no data. Content without data SHALL get no sheet.

#### Scenario: Duplicate and invalid titles
- **WHEN** two blocks are titled "Sales / region"
- **THEN** the workbook has two valid, distinct sheet names derived from that title

#### Scenario: One block fails
- **WHEN** one block's query fails during a whole-report export and others succeed
- **THEN** the file is produced, and the information sheet and the response name the failed block

#### Scenario: Nothing to export
- **WHEN** no block of the report can produce data
- **THEN** the export fails with a reason and no file is downloaded

### Requirement: PDF export
A report SHALL export as a PDF that draws its blocks, including charts and any text or image content, as the viewer draws them, in light theme. Pages SHALL show the report name, data time, applied prompt answers and page numbers. The page layout SHALL be kept where it fits. Long tables and crosstabs SHALL continue over pages with headers repeated, and no block's content SHALL be silently clipped.

#### Scenario: Chart and table report
- **WHEN** a report with a bar chart above a 600-row table is exported as PDF
- **THEN** the chart is drawn, and all 600 rows appear across pages, each page of the table starting with its headers

#### Scenario: Wide block
- **WHEN** a crosstab is wider than a page
- **THEN** it is split by columns across pages with row headers repeated

#### Scenario: PDF row cap
- **WHEN** a table returns more rows than the PDF row limit
- **THEN** the PDF shows rows up to the limit and states how many were left out

### Requirement: PDF rendering is isolated
PDF drawing SHALL happen in a component that is not reachable from outside the QuackUI deployment, receives only the content of the export being drawn, holds no user credentials, and loads nothing from external addresses. If it is unavailable, PDF export SHALL fail with a clear error while CSV and XLSX export keep working.

#### Scenario: External reference
- **WHEN** report content refers to an external address while a PDF is drawn
- **THEN** no request is made to it

#### Scenario: Renderer down
- **WHEN** the renderer is unavailable and a user exports a PDF
- **THEN** the user sees that PDF export is temporarily unavailable, and an XLSX export of the same report succeeds

### Requirement: Live export
Export from a live report SHALL use the on-screen definition, including unsaved edits, applied prompt answers and drill state. The server SHALL compute the data afresh, all from one model version, access scope and source state, and the file SHALL state when. It SHALL NOT take result rows from the requester. A definition that differs from the saved report SHALL be accepted only from users who can edit that report, and SHALL be validated against the model.

#### Scenario: Data changed since viewing
- **WHEN** a source changed after the report was displayed and the user then exports it
- **THEN** the file holds the current data and states the time it was computed

#### Scenario: Source changes during export
- **WHEN** a source file changes while an export's queries are running
- **THEN** the export fails with `source_changed` and no file is produced

#### Scenario: Prompted and drilled
- **WHEN** a viewer has answered Year 2024, drilled into Q2 and exports the table
- **THEN** the file holds the 2024 Q2 data at the drilled level and records both

#### Scenario: Required prompt unanswered
- **WHEN** a required prompt has no answer or default
- **THEN** export of the blocks it holds is unavailable and says why

#### Scenario: Viewer sends a draft
- **WHEN** a user who can view but not edit the report submits an altered definition for export
- **THEN** the API answers 403

### Requirement: Run snapshot export
A finished run SHALL export, in the same formats, from its stored results and definition without running any query. Blocks that failed, were skipped, or whose rows were not kept SHALL be reported as such. Exporting such a block on its own SHALL be refused with the reason.

#### Scenario: Export after the data changed
- **WHEN** the source file has changed since a run and the run is exported
- **THEN** the file holds the values stored with the run

#### Scenario: Rows not kept
- **WHEN** a user exports a single block whose rows were dropped to stay within the run's size budget
- **THEN** the export is refused saying the rows were not kept

#### Scenario: Run still going
- **WHEN** a run is queued or running
- **THEN** it can't be exported yet

### Requirement: Incomplete data is declared
When a file holds less than the full result because of a query row limit, a result size limit, a spreadsheet format limit or the PDF row limit, the user SHALL be told when it downloads. PDF and XLSX SHALL also say so inside the file, naming the block. A CSV SHALL contain only data, and its file name SHALL end in `-incomplete`. A block's own Max rows is not incompleteness.

#### Scenario: Query row cap
- **WHEN** a table export hits the query row limit
- **THEN** the CSV is named with `-incomplete` and the user sees a warning giving the number of rows included

#### Scenario: Spreadsheet limit
- **WHEN** a block has more rows or columns than an XLSX sheet can hold
- **THEN** the sheet is cut at the limit and the information sheet and warning say so

### Requirement: Export limits
Exports SHALL be bounded in concurrency, time and file size by configurable limits. An export over a limit SHALL fail with a clear error and no partial file. Cancelling the download SHALL stop work done only for it.

#### Scenario: Too many at once
- **WHEN** the export queue is full
- **THEN** the API answers 503 with `Retry-After`

#### Scenario: Cancelled download
- **WHEN** the requester disconnects while a PDF export is running
- **THEN** its queries and rendering stop and its slot is freed

#### Scenario: Timeout
- **WHEN** an export exceeds the export time limit
- **THEN** it fails with `export_timeout` and nothing is downloaded

### Requirement: Print
The report document in Reading and a finished run document SHALL offer **Print**, which opens the browser's print dialog on a print layout of what is on screen. The layout SHALL hide application chrome, use light colours, show every returned row up to the PDF row limit, keep headers on continued tables and state anything left out.

#### Scenario: Print a paged report
- **WHEN** a user prints a report whose table is paged
- **THEN** the printout has no ribbon or panes and includes all the table's returned rows

### Requirement: Period dates in exports (from add-relative-date-filters)
A live export SHALL resolve all its periods from one instant in the report's time zone. XLSX and PDF SHALL state each period with its zone and dates; CSV SHALL hold data only. If the dates differ from those on the requester's screen, the requester SHALL be told. Run exports SHALL use the run's recorded dates, and Print the dates on screen, without resolving again.

#### Scenario: Export after midnight
- **WHEN** a view showing yesterday's `today` is exported after midnight
- **THEN** the file uses and states the new date, and the user is told it differs from the screen

#### Scenario: Old run
- **WHEN** a run with a "previous month" filter is exported two months later
- **THEN** the file holds the stored rows and states the recorded dates

### Requirement: Calculations in exports (from add-calculated-fields)
CSV, XLSX, PDF and Print SHALL show calculated fields' computed values under their labels, for live and run exports, never as spreadsheet formulas. A run export SHALL use the values and labels recorded with the run.

#### Scenario: Calculated column
- **WHEN** a table with Margin % is exported as XLSX
- **THEN** the column is headed Margin % and holds numbers, not formulas

#### Scenario: Formula changed after a run
- **WHEN** a calculation is edited after a run and the run is exported
- **THEN** the file holds the run's values and labels

### Requirement: Formatting in exports
XLSX exports SHALL show matched highlight rules and colour scales as light-theme cell styles, keep bold, and attach each matched rule's note, or else its condition, to its cell without changing the value. PDF and Print SHALL highlight as the viewer does in light theme. CSV SHALL hold values only. Run exports SHALL use the formatting the run recorded. This styling is in addition to the number formats and bold headers of any XLSX export.

#### Scenario: Highlight in Excel
- **WHEN** a negative margin with an icon-only "Loss" rule is exported as XLSX
- **THEN** the cell is a number with the negative style and a comment "Loss"

#### Scenario: CSV
- **WHEN** the same table is exported as CSV
- **THEN** the file holds only the values

### Requirement: Tabs in exports
Whole-report exports SHALL cover every tab, including tabs never opened, in tab order and then reading order. XLSX SHALL have a sheet per data block and its information sheet SHALL name each sheet's tab. Block export SHALL be offered for data blocks only. Print SHALL print the tab shown, with its sections.

#### Scenario: Unopened tab
- **WHEN** a viewer exports a two-tab report without opening the second tab
- **THEN** the file includes the second tab's blocks

### Requirement: Sections in data files
In CSV and XLSX a sectioned block SHALL be one table or grid with the section dimension first, unless the block already shows it, covering every returned section value, even past the on-screen limit. A crosstab SHALL include the columns of all sections, with totals and Max rows applied per section. Server row-cap cuts SHALL be declared as incomplete.

#### Scenario: Sectioned table as CSV
- **WHEN** a top 3 table sectioned by Region is exported as CSV
- **THEN** it has a Region column and up to 3 rows for each region

### Requirement: Tabs and content in PDF
PDF SHALL draw tabs in order, each starting a page headed by its name, with sections as the viewer draws them, plus text and image blocks, and SHALL state omitted sections. As an exception to the nothing-to-export rule, a PDF of a report holding only text or images SHALL be produced.

#### Scenario: Historical report with an image
- **WHEN** a run with a sectioned first tab and a logo on its second tab, since removed from the report, is exported as PDF
- **THEN** the PDF shows the recorded sections and the logo

#### Scenario: Content only
- **WHEN** a report holding only a text block is exported as XLSX and as PDF
- **THEN** XLSX fails as nothing to export, and the PDF shows the text

### Requirement: Images in isolated rendering
Images for a PDF SHALL be supplied to the renderer with the export content, only after access is checked and only those the exported report or run uses. The renderer SHALL gain no credentials, network access or route for fetching images.

#### Scenario: Draft naming another report's image
- **WHEN** a submitted draft names an image belonging to another report
- **THEN** the export is refused as invalid and that image is never loaded into it

### Requirement: Value formats in files
In XLSX, Currency SHALL become a cell format with the currency's symbol, grouping and decimals; Custom SHALL become its pattern with all literal text quoted; Compact SHALL become a grouped number with its decimals. Crosstab cells and totals SHALL use their measure's format, and row and column headers their dimension's. PDF and Print SHALL show values as the viewer does, in the renderer's locale for PDF. CSV SHALL be unaffected.

#### Scenario: Currency in XLSX
- **WHEN** a table whose Net amount defaults to Currency GBP with 2 decimals is exported as XLSX
- **THEN** the cell holds 1234.5 displayed as `£1,234.50`

#### Scenario: Custom pattern in XLSX
- **WHEN** a crosstab measure with the pattern `#,##0.0,,"M"` is exported as XLSX
- **THEN** its cells and totals use that cell format and hold unscaled values

#### Scenario: Crosstab headers in PDF
- **WHEN** a crosstab whose Order date column field is shown as Month is exported as PDF or XLSX
- **THEN** its column headers read like `Mar 2024`

#### Scenario: Compact in XLSX
- **WHEN** a Compact column with 1 decimal holding 1234567 is exported as XLSX
- **THEN** the cell holds 1234567 displayed as `1,234,567.0`

#### Scenario: CSV unchanged
- **WHEN** the same table is exported as CSV
- **THEN** the field is `1234.5`
