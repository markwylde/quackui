# Spec Delta

## MODIFIED Requirements

### Requirement: Creating and moving reports
Creating or duplicating a report SHALL need the editor role, edit on the target folder and use of the model. Duplicating SHALL also need view of the original. A duplicate that names no folder SHALL go to the original's folder if the caller can edit it, and otherwise to My reports. Moving a report SHALL need edit on the report and on the target folder. A move SHALL keep the report's id, revision, revision history, schedules and runs, and SHALL change who can access them at once.

#### Scenario: Publish a private report
- **WHEN** an editor moves a report from My reports to a folder they can edit
- **THEN** users with view on that folder and use of the model can open it and its runs, and those with edit can see its history

#### Scenario: Duplicate from a view-only folder
- **WHEN** an editor duplicates a report they can only view
- **THEN** the copy can go only to folders they can edit, defaulting to My reports

#### Scenario: Duplicate without naming a folder
- **WHEN** a client duplicates a report with no request body and can edit the report's folder
- **THEN** the copy is created in that same folder
