# Spec Delta

## ADDED Requirements

### Requirement: Calculation commands
Browser commands SHALL list, validate, create, edit and delete model and report calculations with the interface's permissions, draft, undo and error behaviour. Command help SHALL describe the formula language and give examples of each role.

#### Scenario: Validate before creating
- **WHEN** an agent validates a formula with an unknown reference
- **THEN** it receives the problem and position, and the draft is unchanged
