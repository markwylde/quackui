# Spec Delta

## ADDED Requirements

### Requirement: Statistics under row security
Source catalogs hold statistics computed over all rows. For every non-admin, the source API and screens SHALL omit row counts and sampled column statistics of each table that any row-secured model uses, whether or not the user can use that model. Tables, columns, keys and comments SHALL still be shown for sources the user can browse. No other response to a non-admin SHALL carry the omitted statistics.

#### Scenario: Hidden secured model
- **WHEN** a viewer who can use only an unsecured model browses a table that a secured model they cannot use also reads
- **THEN** its columns are shown without row counts or distinct counts, in API responses as well as on screen, and the page loads normally

#### Scenario: Unsecured table
- **WHEN** the same viewer browses a table that no secured model uses
- **THEN** its statistics are shown

#### Scenario: Admin
- **WHEN** an admin browses the same source
- **THEN** all statistics are shown
