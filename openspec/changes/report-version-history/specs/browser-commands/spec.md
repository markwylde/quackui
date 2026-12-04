# Spec Delta

## ADDED Requirements

### Requirement: Report version commands
Browser commands SHALL list a report's kept revisions, compare one with the current revision, and restore one, with the interface's permissions and checks. Restoring SHALL ask for the same confirmation as the page, and SHALL be refused with `unsaved_changes` while that report's builder has unsaved changes.

#### Scenario: Restore by command
- **WHEN** an editor's agent lists a report's revisions, compares revision 2, restores it and the user confirms
- **THEN** it gets the changes, then the report at a new revision with revision 2's content

#### Scenario: Unsaved changes
- **WHEN** an agent restores a revision of a report whose builder has unsaved changes
- **THEN** the command fails with `unsaved_changes` and nothing changes

#### Scenario: Viewer's agent
- **WHEN** a viewer's agent lists a report's revisions
- **THEN** the command fails as forbidden
