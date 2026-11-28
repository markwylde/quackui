# Spec Delta

## ADDED Requirements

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
