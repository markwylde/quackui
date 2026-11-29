# data-sources Specification

## ADDED Requirements

### Requirement: Catalogs under column security
For a non-admin, the source API and screens SHALL omit columns hidden from them, with the keys that name them at either end, and SHALL omit statistics and dependencies of every protected column they do not have in full. While a protection of the source names a column its catalog lacks, all the source's statistics and row counts SHALL be withheld from non-admins. No other response to a non-admin SHALL carry the omitted statistics.

#### Scenario: Hidden column
- **WHEN** a viewer without a grant browses the table of a protected column
- **THEN** the column is absent, and the table's other columns are shown

#### Scenario: Masked column
- **WHEN** a viewer with masked access browses it
- **THEN** its name and type are shown without distinct count, minimum or maximum

#### Scenario: Renamed column
- **WHEN** a protected column was renamed in the file and the admin hasn't acted yet
- **THEN** no statistics of the source are shown to viewers
