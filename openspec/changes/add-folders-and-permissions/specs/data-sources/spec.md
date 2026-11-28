# Spec Delta

## MODIFIED Requirements

### Requirement: Source access by role
Admins SHALL be able to list and browse all sources. Other users SHALL list and browse only sources attached to the current version of a model they have use of; other source ids SHALL answer 404. Only admins SHALL be able to rescan, upload or delete. Sources SHALL be referenced in the API only by id, never by a client-supplied path.

#### Scenario: Viewer browses catalog
- **WHEN** a viewer with use of a model on the retail source opens the Sources page
- **THEN** they see that source and can browse tables and columns, but no Rescan, Upload or Delete actions

#### Scenario: Unrelated source
- **WHEN** a viewer requests a source used by no model they can use
- **THEN** the API answers 404

#### Scenario: Path not accepted
- **WHEN** a client calls a source endpoint with a file path instead of a source id
- **THEN** the request is rejected and no file outside the source registry is read
