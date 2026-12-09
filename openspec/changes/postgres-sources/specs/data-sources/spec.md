# Spec Delta

## MODIFIED Requirements

### Requirement: Source access by role
Admins SHALL be able to list and browse all sources. Other users SHALL list and browse only sources attached to the current version of a model they have use of; other source ids SHALL answer 404. Only admins SHALL be able to rescan, upload, delete, or add, edit or test a Postgres source. A Postgres source's connection details SHALL be shown to admins only. Sources SHALL be referenced in the API only by id, never by a client-supplied path.

#### Scenario: Viewer browses catalog
- **WHEN** a viewer with use of a model on the retail source opens the Sources page
- **THEN** they see that source and can browse tables and columns, but no Rescan, Upload or Delete actions

#### Scenario: Unrelated source
- **WHEN** a viewer requests a source used by no model they can use
- **THEN** the API answers 404

#### Scenario: Path not accepted
- **WHEN** a client calls a source endpoint with a file path instead of a source id
- **THEN** the request is rejected and no file outside the source registry is read

#### Scenario: Viewer browses a Postgres source
- **WHEN** a viewer with use of a model on a Postgres source opens that source
- **THEN** they can browse its tables and columns but see no host, port, database, username or TLS mode

### Requirement: Sources screens
File › Sources SHALL list every source with name, location (`data`, `uploads` or `postgres`), relative path, size, table count, status and last scan time, with a preview of the selected source (its format, its tables and the main actions). Opening a source SHALL open a source document listing its tables (with row counts and comments) and, per table, its columns (type, nullability, comment, primary key, unique and foreign key markers, approximate distinct count), plus its relationships. For a Postgres source the list SHALL show no size, and admins SHALL see its host, port, database, username, TLS mode, schemas and whether a password is set in the preview and document. For a CSV source the preview and document SHALL also show the detected dialect, and the document SHALL show its read settings. A rescan or upload SHALL update the list without reloading the page. Rescan, Upload, Add Postgres, editing or deleting a Postgres source, New model from this source and changing CSV read settings SHALL be offered to admins only.

#### Scenario: Browse a table
- **WHEN** a user opens the retail source and selects the `sales` table
- **THEN** they see each column's type, comment and key markers, and which dimension each foreign key points to

#### Scenario: Error shown
- **WHEN** a source is in status `error`
- **THEN** the list, preview and document show the reason

#### Scenario: Viewer actions
- **WHEN** a viewer opens File › Sources
- **THEN** they can browse sources but see no Rescan, Upload, Add Postgres or New model actions

#### Scenario: Detected dialect shown
- **WHEN** a user opens a CSV source that was read with semicolons as delimiters and a header row
- **THEN** the source shows delimiter `;`, header yes, and each column with its detected type

#### Scenario: Viewer cannot change settings
- **WHEN** a viewer opens a CSV source document
- **THEN** they see its settings and detected dialect but cannot change them

#### Scenario: Postgres connection shown to an admin
- **WHEN** an admin selects a Postgres source
- **THEN** the preview shows its host, port, database, username, TLS mode and "password set", with Edit and Delete actions

#### Scenario: Postgres source document for a viewer
- **WHEN** a viewer opens a Postgres source document
- **THEN** they see its tables and columns, its location `postgres` and no size, connection details or Edit and Delete actions

### Requirement: Sources folder tree
File › Sources SHALL show its sources as a folder tree built from each data source's relative path: one collapsible row per directory, nested under its parent, with its file count and total size across nested folders. Top-level data files SHALL stay at the top level, uploads SHALL sit in a top-level `uploads/` folder, and Postgres sources in a top-level `postgres/` folder, listed by name. Folders SHALL start expanded and each user's collapsed folders SHALL be remembered in their browser. Selecting a folder SHALL preview its path, file count and size.

#### Scenario: Folders from directories
- **WHEN** the data folder holds `silver/dnb/country=BE/be_geocodes_dnb.parquet` and `silver/dnb/country=BE/be_prepared_dnb.parquet`
- **THEN** Sources shows `silver/`, `dnb/` and `country=BE/` as nested folder rows, each with 2 files and their combined size, and both files under `country=BE/`

#### Scenario: Top-level files
- **WHEN** a file sits directly in the data folder
- **THEN** it is listed at the top level, after the folders and before `uploads/`

#### Scenario: Uploads folder
- **WHEN** an admin has uploaded a file
- **THEN** it appears under a top-level `uploads/` folder, separate from any data directory named `uploads`

#### Scenario: Collapsed folders remembered
- **WHEN** a user collapses `silver/` and reloads Sources
- **THEN** `silver/` is still collapsed and its files are hidden, while another user in the same browser sees it expanded

#### Scenario: Keyboard
- **WHEN** a folder row is focused
- **THEN** Left collapses it, Right expands it and Enter toggles it, and Left on a file moves to its folder

#### Scenario: Folder preview
- **WHEN** a user selects `silver/dnb/`
- **THEN** the preview shows `data/silver/dnb/`, its file count and total size

#### Scenario: Collapsing hides the selection
- **WHEN** the selected file's folder is collapsed
- **THEN** that folder becomes the selection

#### Scenario: Selecting a hidden file
- **WHEN** a file inside a collapsed folder is selected by link, upload or browser command
- **THEN** its folders expand and the file is selected

#### Scenario: Filter shows parents
- **WHEN** a user filters by `geocodes` while `silver/` is collapsed
- **THEN** the list shows `silver/`, `dnb/`, `country=BE/` and `be_geocodes_dnb.parquet`, and no other files, with counts covering the match only
- **AND** clearing the filter shows `silver/` collapsed again

#### Scenario: Moving a file on disk
- **WHEN** a file is moved to another directory in the data folder and the folder is rescanned
- **THEN** a new source appears under its new directory, and the old source stays as `missing` under its old directory

#### Scenario: Postgres folder
- **WHEN** an admin has added Postgres sources named `warehouse` and `crm`
- **THEN** they appear by name under a top-level `postgres/` folder after `uploads/`, separate from any data directory named `postgres`

#### Scenario: Postgres folder preview
- **WHEN** a user selects the `postgres/` folder
- **THEN** the preview shows `Postgres`, its source count and no size

### Requirement: Source pickers grouped by folder
The source pickers for a model (New › Model and the model editor's attach and replace menus) SHALL group sources by the data folder's directories, in the same order as File › Sources, with uploads under `uploads/` and Postgres sources under `postgres/`.

#### Scenario: New model picker
- **WHEN** an admin opens New › Model and the data folder holds `silver/dnb/be.parquet` and `top.duckdb`
- **THEN** `be.parquet` is listed under the nested `silver/` and `dnb/` folder headings, and `top.duckdb` at the top level

#### Scenario: Same file name in two folders
- **WHEN** `country=BE/companies.parquet` and `country=LU/companies.parquet` are both ready
- **THEN** each picker shows them under different folders, so they can be told apart

#### Scenario: Attach menu
- **WHEN** an admin opens **Attach another source…** in the model editor
- **THEN** the unattached ready sources are grouped under their folder paths, such as `data/silver/dnb/` and `uploads/`

#### Scenario: Postgres source in the picker
- **WHEN** an admin opens New › Model and a Postgres source named `warehouse` is ready
- **THEN** `warehouse` is listed under the `postgres/` heading
