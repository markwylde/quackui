# Spec Delta

## MODIFIED Requirements

### Requirement: Sources screens
File › Sources SHALL list every source with name, location (`data` or `uploads`), relative path, size, table count, status and last scan time, with a preview of the selected source (its tables and the main actions). Opening a source SHALL open a source document listing its tables (with row counts and comments) and, per table, its columns (type, nullability, comment, primary key, unique and foreign key markers, approximate distinct count), plus its relationships. A rescan or upload SHALL update the list without reloading the page. Rescan, Upload and New model from this source SHALL be shown to admins only.

#### Scenario: Browse a table
- **WHEN** a user opens the retail source and selects the `sales` table
- **THEN** they see each column's type, comment and key markers, and which dimension each foreign key points to

#### Scenario: Error shown
- **WHEN** a source is in status `error`
- **THEN** the list, preview and document show the reason

#### Scenario: Viewer actions
- **WHEN** a viewer opens File › Sources
- **THEN** they can browse sources but see no Rescan, Upload or New model actions
