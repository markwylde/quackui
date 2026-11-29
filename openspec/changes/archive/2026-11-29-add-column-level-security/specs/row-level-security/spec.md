# row-level-security Specification

## MODIFIED Requirements

### Requirement: Access key
Two access keys for a model SHALL be equal only when the effective row filter, the model's row security policy revision, and its source bindings, tables, joins and rule dimension bindings are all the same. The key SHALL also cover the user's column access, and every change to the protections of a source any version of the model has used SHALL change it. Every change to its row security settings, rules or open tables SHALL change the revision. While a model's row security and its sources' protections have never been changed, its key SHALL be one constant. Where equality cannot be established, access SHALL be denied.

#### Scenario: Join repointed
- **WHEN** a secured model's country join is changed from billing to shipping country while a user's rule still reads Country is "UK"
- **THEN** their access key changes, and they can no longer read data of runs made before the change

#### Scenario: Turned off again
- **WHEN** row security is enabled on a model and later turned off
- **THEN** data of runs recorded before it was turned off is readable only by admins

#### Scenario: Column grant changed
- **WHEN** a group's grant on a protected column of the model's source changes
- **THEN** non-admins' access keys for the model change
