# Spec Delta

## MODIFIED Requirements

### Requirement: Query access
A signed-in user SHALL be able to run, batch and preview queries only on models they have use of; admins on all. For any other model the API SHALL answer 404 before compiling, running or reading the cache. Anonymous requests SHALL get 401, and requests failing the origin check 403.

#### Scenario: Viewer runs a query
- **WHEN** a viewer with use of a model posts a query for it
- **THEN** they receive the result

#### Scenario: No use
- **WHEN** a user without use posts a query, batch or SQL preview
- **THEN** each answers 404 and reveals nothing about the model
