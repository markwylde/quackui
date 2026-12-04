# Spec Delta

## MODIFIED Requirements

### Requirement: Report revisions
Each save SHALL increase the report's revision. A save based on an outdated revision SHALL be rejected with 409 `stale_revision`. Each revision SHALL be kept, within the retention limit, as `report-versions` describes.

#### Scenario: Concurrent edits
- **WHEN** two editors open revision 3 of a report and both save
- **THEN** the first save makes revision 4, and the second is rejected with 409 `stale_revision`

#### Scenario: Earlier revision kept
- **WHEN** an editor saves revision 3 of a report
- **THEN** revision 3 can still be read from the report's history
