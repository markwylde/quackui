# Spec Delta

## ADDED Requirements

### Requirement: Recorded aggregate changes
The system SHALL record defining, changing, deleting and manually refreshing a model's aggregates, naming the admin, the model and the aggregate's label, and for a change the settings that changed (label, table, grain, measures, enabled, auto refresh), without the full definition. A change that alters nothing, and automatic builds, SHALL NOT be recorded.

#### Scenario: Aggregate defined
- **WHEN** an admin defines "Sales by month" on Retail
- **THEN** an entry names the admin, Retail and "Sales by month"

#### Scenario: Aggregate disabled
- **WHEN** an admin disables an aggregate
- **THEN** an entry names it and says enabled changed

#### Scenario: Automatic build
- **WHEN** a stale aggregate is rebuilt automatically
- **THEN** no entry is recorded
