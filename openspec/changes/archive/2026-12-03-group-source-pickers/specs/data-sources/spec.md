# Data Sources Delta

## ADDED Requirements

### Requirement: Source pickers grouped by folder
The source pickers for a model (New › Model and the model editor's attach and replace menus) SHALL group sources by the data folder's directories, in the same order as File › Sources, with uploads under `uploads/`.

#### Scenario: New model picker
- **WHEN** an admin opens New › Model and the data folder holds `silver/dnb/be.parquet` and `top.duckdb`
- **THEN** `be.parquet` is listed under the nested `silver/` and `dnb/` folder headings, and `top.duckdb` at the top level

#### Scenario: Same file name in two folders
- **WHEN** `country=BE/companies.parquet` and `country=LU/companies.parquet` are both ready
- **THEN** each picker shows them under different folders, so they can be told apart

#### Scenario: Attach menu
- **WHEN** an admin opens **Attach another source…** in the model editor
- **THEN** the unattached ready sources are grouped under their folder paths, such as `data/silver/dnb/` and `uploads/`
