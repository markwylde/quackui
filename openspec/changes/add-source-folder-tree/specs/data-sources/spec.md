# Data Sources Delta

## ADDED Requirements

### Requirement: Sources folder tree
File › Sources SHALL show its sources as a folder tree built from each data source's relative path: one collapsible row per directory, nested under its parent, with its file count and total size across nested folders. Top-level data files SHALL stay at the top level and uploads SHALL sit in a top-level `uploads/` folder. Folders SHALL start expanded and each user's collapsed folders SHALL be remembered in their browser. Selecting a folder SHALL preview its path, file count and size.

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
