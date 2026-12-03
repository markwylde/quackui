# Spec Delta

## ADDED Requirements

### Requirement: Runs keep their formats
A run SHALL show and export its values in the report formats it was run with and the model defaults recorded with its results, even after the report or model changes.

#### Scenario: Model default changed later
- **WHEN** Net amount's model default changes from Currency GBP to Number after a run
- **THEN** that run still shows `£` values, and a new run shows plain numbers
