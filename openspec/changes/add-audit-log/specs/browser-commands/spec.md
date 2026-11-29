# Spec Delta

## ADDED Requirements

### Requirement: Audit log commands
Browser commands SHALL list filtered audit entries a page at a time, export them, and read and set retention, for admins only. A command that shortens retention SHALL ask for the same confirmation as the page.

#### Scenario: List refused sign-ins
- **WHEN** an admin's script lists entries of kind sign-in with result failure
- **THEN** it receives those entries and a cursor when more exist

#### Scenario: Viewer
- **WHEN** a viewer's script invokes an audit command
- **THEN** it is refused and no request is sent

#### Scenario: Filter the page
- **WHEN** an admin's script filters the visible audit list by kind
- **THEN** the page and its address show that filter
