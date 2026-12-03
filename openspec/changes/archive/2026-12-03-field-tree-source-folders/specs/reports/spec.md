# Reports Delta

## ADDED Requirements

### Requirement: Fields grouped by source folder
The Fields pane of the report editor and of a model's page SHALL nest each table's field folder under the data folder directories of the source file it comes from, with uploads under `uploads/`, leaving out directories shared by every table of the model. Directory folders SHALL collapse and be remembered like table folders.

#### Scenario: Tables from different directories
- **WHEN** a model's tables come from `silver/dnb/be.parquet` and `gold/company/lu.parquet`
- **THEN** the Fields pane shows `gold/` › `company/` with the `lu` table's fields, and `silver/` › `dnb/` with the `be` table's fields

#### Scenario: One directory
- **WHEN** all of a model's sources sit in `samples/`
- **THEN** the Fields pane shows the table folders at the top level, as before

#### Scenario: Collapsed directory remembered
- **WHEN** a user collapses `silver/` in the Fields pane and reopens the report
- **THEN** `silver/` is still collapsed
