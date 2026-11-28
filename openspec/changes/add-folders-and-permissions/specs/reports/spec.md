# Spec Delta

## ADDED Requirements

### Requirement: Browsing report folders
File › Reports SHALL show the folders the user can see, including My reports, and list the selected folder's viewable reports. Searching SHALL cover all viewable reports and show each one's folder. Move SHALL appear only when permitted.

#### Scenario: Search across folders
- **WHEN** a user searches for a report that is in a subfolder
- **THEN** it is listed with its folder, and reports they cannot view are not

## MODIFIED Requirements

### Requirement: Report storage
A report SHALL belong to one model and one folder and SHALL hold:
- a name, unique ignoring case among the reports on the same model in its folder;
- an optional description;
- report filters, some of which may be prompts;
- a layout (free-form with snapping on or off, or grid);
- an ordered list of 0 to 20 blocks, each with a position and size.

A table block SHALL store each column as a field with optional header text, width, format and alignment. The report SHALL record who created it and who last saved it, with times. A definition without layout, from before layouts existed, SHALL be read as a free-form layout that flows its blocks in order using their old widths. A table whose columns were saved as plain field ids SHALL be read as columns with no settings.

#### Scenario: Duplicate name
- **WHEN** an editor creates a report named "sales" in a folder that already holds "Sales" on the same model
- **THEN** the API answers 409 `name_taken`

#### Scenario: Same name on a model the editor can't use
- **WHEN** a folder holds "Salaries" on a model an editor may not use, and that editor creates "Salaries" there on another model
- **THEN** the report is created, revealing nothing about the hidden one

#### Scenario: Move onto a taken name
- **WHEN** an editor moves "Sales" into a folder that already holds "sales" on the same model
- **THEN** the API answers 409 `name_taken` and the report stays where it was

#### Scenario: Report saved before layouts
- **WHEN** a report saved with a full-width table and two half-width charts is opened
- **THEN** the table spans the page and the two charts sit side by side below it, and the next save stores their positions

#### Scenario: Table saved before column settings
- **WHEN** a report whose table stored its columns as the field ids of Brand and List price is opened
- **THEN** the table shows Brand and List price with default headers, widths, formats and alignment, and the next save stores them as columns

### Requirement: Report access by role
Users SHALL list, open and run only reports they can view. Creating, editing, renaming, duplicating, moving and deleting SHALL follow the effective report permissions of `access-control`. Viewers' writes SHALL return 403 for any report id. For others, writing a visible report without edit SHALL return 403, and requests for a hidden report SHALL return 404. A report created without a folder SHALL go to the creator's My reports. Writes SHALL be CSRF-protected.

#### Scenario: Viewer opens a report
- **WHEN** a viewer opens a report they can view
- **THEN** they see its blocks with data and no Edit, Duplicate or Delete actions, and a save request returns 403

#### Scenario: Duplicate
- **WHEN** an editor with edit on its folder duplicates "Sales overview" into that folder
- **THEN** a new report "Sales overview (copy)" with the same model and definition exists at revision 1, owned by that editor

### Requirement: Reports screens
File › Reports SHALL list reports with name, model, last editor and last update time, filterable by model, with a preview of the selected report. File › New SHALL let users who can edit a folder create a report by choosing a name, model and folder. Opening a report SHALL open its document in Reading, which lays out blocks as saved. Edit (Editing), Duplicate and Delete SHALL appear only when permitted. Delete SHALL ask for confirmation. A report with no blocks SHALL say so in Reading.

#### Scenario: Create a report
- **WHEN** an editor chooses File › New, names a report "Sales overview" and picks the Retail model and a folder
- **THEN** its document opens in Editing on an empty canvas that invites dragging a field onto it, and the report appears in that folder after saving
