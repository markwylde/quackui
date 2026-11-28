# Spec Delta

## ADDED Requirements

### Requirement: Alerts on sectioned blocks
Alerts SHALL be offered only for data blocks, on any tab. An alert on a sectioned block SHALL evaluate its returned rows across all sections, including sections past the on-screen limit. A Max rows cut in any section SHALL make the result incomplete.

#### Scenario: Match beyond the shown sections
- **WHEN** the only value over the threshold is in the 150th section of a complete result
- **THEN** the alert is true

#### Scenario: Cut section without a match
- **WHEN** one section's rows were cut by Max rows and no returned value matches
- **THEN** the outcome is `not_evaluated`
