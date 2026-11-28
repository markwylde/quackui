## MODIFIED Requirements

### Requirement: Model access by role
Every signed-in user SHALL be able to list models and read any version's definition and field tree. Only admins SHALL be able to create, edit, rename or delete models. Deleting a model SHALL also delete its versions. Deleting a model that reports use SHALL be refused with 409 `model_in_use`, stating how many reports use it.

#### Scenario: Editor reads a model
- **WHEN** an editor opens a model
- **THEN** they see its field tree and versions but no Edit or Delete actions, and edit requests return 403

#### Scenario: Model used by reports
- **WHEN** an admin deletes a model that two reports use
- **THEN** the API answers 409 `model_in_use` saying 2 reports use it, and the model and reports are unchanged
