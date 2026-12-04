## MODIFIED Requirements

### Requirement: Content uses the schedule owner's access
Scheduled runs, alerts and delivered content SHALL be computed with the access and row restrictions of the schedule's owner, who is its last saver, or the user it was transferred to when its owner was deleted. Saving deliveries or an alert SHALL count as saving the schedule. An owner who is disabled, deleted or unable to edit the report's schedules, when the turn fires or the run executes, SHALL fail the run with `owner_unavailable`.

#### Scenario: Another editor changes recipients
- **WHEN** a second editor adds a recipient to a schedule
- **THEN** the second editor is told they will become the owner, and later runs use their access

#### Scenario: Owner disabled
- **WHEN** a schedule fires after its owner is disabled
- **THEN** a failed run with `owner_unavailable` is recorded, no data is sent and opted-in deliveries get a failure notice

#### Scenario: Owner deleted
- **WHEN** a schedule's owner is deleted and the schedule transferred to another editor
- **THEN** later runs use the new owner's access
