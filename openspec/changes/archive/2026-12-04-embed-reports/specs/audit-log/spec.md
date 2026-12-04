# Spec Delta

## ADDED Requirements

### Requirement: Recorded embedding
The system SHALL record creating, changing, rotating and deleting embedding apps, and each embedded view returned. No entry SHALL hold a secret or token. A view SHALL NOT be returned unless its entry is recorded. Views SHALL be recorded with no actor, holding the app, the report, the group, the token's external user id, the names of the attributes it set (not their values) and the client address. Views answered with 401, 404 or 503 SHALL NOT be recorded.

#### Scenario: App created
- **WHEN** an admin creates an app
- **THEN** an entry names the admin, the app, its origins and its groups, without its secret

#### Scenario: Embedded view
- **WHEN** a host shows a report through a token whose `sub` is "user-42"
- **THEN** an entry with no actor holds the app, the report, the group, "user-42" and the client address

#### Scenario: Secret rotated
- **WHEN** an admin rotates an app's secret
- **THEN** an entry names the admin and the app
